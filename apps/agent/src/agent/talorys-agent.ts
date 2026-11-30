import { Agent } from "agents";
import type { Automation } from "@talorys/shared";
import type { Env } from "../env";
import { migrate } from "../db/migrations";
import { createServices, type Services } from "../services/container";
import type { Scheduler } from "./scheduling";
import { AgentRunner } from "./runner";
import { createApi } from "../api/app";
import { CloudflareWorkersAIProvider } from "../ai/workers-ai";
import { MockAIProvider } from "../ai/mock";
import type { AIProvider } from "../ai/provider";
import { localDayBounds, formatLocal } from "../services/time";
import { semanticExtensions } from "../semantic";
import { AppError } from "../api/errors";
import { semanticNeighbors } from "../semantic/neighbors";
import { CLEF_MODEL, type ClefRun } from "../memory/conflict";
import { elegirModelo } from "../ai/workers-ai";

// ESTO ES CLAVE PARA QUE CLOUDFLARE REGISTRE LOS NUEVOS DOs
export { TuringAgent } from "../agents/turing-agent";
export { TeslaAgent } from "../agents/tesla-agent";
export { SandboxAgent } from "../agents/sandbox-agent";

interface AgentState { unread: number; }
interface AutomationPayload { automationId: string; }
const api = createApi();

export class TalorysAgent extends Agent<Env, AgentState> {
  override initialState: AgentState = { unread: 0 };
  private _services: Services | null = null;
  readonly activeRuns = new Map<string, AbortController>();

  get services(): Services {
    if (!this._services) {
      const scheduler: Scheduler = {
        schedule: async (at, automationId) => {
          const s = await this.schedule<AutomationPayload>(at, "runAutomation", { automationId });
          return s.id;
        },
        cancel: async (id) => { await this.cancelSchedule(id); },
        exists: async (id) => (await this.getScheduleById(id)) !== undefined,
      };
      this._services = createServices(
        this.ctx.storage, this.env, scheduler,
        {
          clef: () => this.clefRun(),
          neighbors: (memory, opts) => semanticNeighbors(this.services, this.env, memory, opts),
          ...(this.env.TALORYS_ENV === "development" ? { onAiCheck: (check) => console.info("memory.ai_check", JSON.stringify(check)) } : {}),
        },
        (work) => this.ctx.waitUntil(work)
      );
      migrate(this._services.db);
    }
    return this._services;
  }

  // ============================================================
  // RPC: COMUNICACIÓN CON LOS GENIOS Y SANDBOX
  // ============================================================
  
  async invocarTuring(codigo: string, contexto: string) {
    const id = this.env.TURING_AGENT.idFromName("main");
    const stub = this.env.TURING_AGENT.get(id) as any;
    return await stub.evaluarCodigo(codigo, contexto);
  }

  async invocarTesla(problema: string) {
    const id = this.env.TESLA_AGENT.idFromName("main");
    const stub = this.env.TESLA_AGENT.get(id) as any;
    return await stub.proponerSolucion(problema);
  }

  async probarEnSandbox(codigo: string, lenguaje: string) {
    const id = this.env.SANDBOX_AGENT.idFromName("main");
    const stub = this.env.SANDBOX_AGENT.get(id) as any;
    return await stub.ejecutarEnGitHub(codigo, lenguaje);
  }

  // ============================================================
  // HERRAMIENTAS DE GITHUB (Memoria a largo plazo)
  // ============================================================
  
  async leerDeGitHub(path: string, repo: string = "Prometeo") {
    const url = `https://api.github.com/repos/yeinierliranzavalle-netizen/${repo}/contents/${path}`;
    const res = await fetch(url, {
      headers: { "Authorization": `Bearer ${this.env.GITHUB_TOKEN}`, "Accept": "application/vnd.github.v3.raw" }
    });
    return res.ok ? await res.text() : null;
  }

  async escribirEnGitHub(path: string, contenido: string, repo: string = "Prometeo") {
    const url = `https://api.github.com/repos/yeinierliranzavalle-netizen/${repo}/contents/${path}`;
    // Necesitamos obtener el SHA si el archivo ya existe
    const getRes = await fetch(url, { headers: { "Authorization": `Bearer ${this.env.GITHUB_TOKEN}` } });
    let sha = undefined;
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    }
    
    const b64Content = btoa(unescape(encodeURIComponent(contenido)));
    const body: any = { message: "Update via Ayanokōji", content: b64Content };
    if (sha) body.sha = sha;

    const res = await fetch(url, {
      method: "PUT",
      headers: { "Authorization": `Bearer ${this.env.GITHUB_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return res.ok;
  }

  // ============================================================
  // RESTO DEL CÓDIGO ORIGINAL DE TALORYS
  // ============================================================
  override async onStart(): Promise<void> {
    const services = this.services;
    try {
      const { repaired } = await services.automations.reconcile();
      if (repaired > 0) services.activity.record("automation.reconciled", `Recovered ${repaired} schedule(s)`);
    } catch (error) { console.error("Reconciliation failed", error); }
  }

  override async onRequest(request: Request): Promise<Response> { return api.fetch(request, { agent: this, env: this.env }); }
  override async onBeforeSubAgent(): Promise<Response> { return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 }); }

  aiProvider(mensaje?: string, esAutomatizacion: boolean = false): AIProvider | null {
    const settings = this.services.settings.get();
    if (settings.demoMode) return new MockAIProvider();
    if (this.env.TALORYS_ENV === "development" && this.env.TALORYS_MOCK_AI === "1") return new MockAIProvider();
    if (!this.env.AI) return null;
    const modelo = mensaje ? elegirModelo(mensaje, esAutomatizacion) : settings.model;
    return new CloudflareWorkersAIProvider(this.env.AI, modelo);
  }

  clefRun(): ClefRun | null {
    if (!this.env.AI || !(this.aiProvider() instanceof CloudflareWorkersAIProvider)) return null;
    const ai = this.env.AI;
    return (request, signal) => ai.run(CLEF_MODEL, { ...request }, { signal });
  }

  runner(mensaje?: string, esAutomatizacion: boolean = false): AgentRunner {
    return new AgentRunner(
      this.services, this.aiProvider(mensaje, esAutomatizacion),
      semanticExtensions(this.services, this.env, (work) => this.ctx.waitUntil(work)),
      this.services.mcp.chatTools()
    );
  }

  refreshUnread(): void {
    const unread = this.services.notifications.unreadCount();
    if (unread !== this.state.unread) this.setState({ unread });
  }

  async runAutomation(payload: AutomationPayload, schedule: { id: string }): Promise<void> {
    await this.services.automations.fire(payload.automationId, schedule.id, (a) => this.executeAutomation(a));
    this.refreshUnread();
  }

  async runAutomationNow(id: string) {
    const run = await this.services.automations.runNow(id, (a) => this.executeAutomation(a));
    this.refreshUnread();
    return run;
  }

  private async executeAutomation(a: Automation): Promise<{ status: "success" | "skipped"; result: string }> {
    const s = this.services;
    const settings = s.settings.get();
    switch (a.kind) {
      case "reminder": {
        s.notifications.create({ title: "Reminder", body: a.message || a.name, automation_id: a.id });
        return { status: "success", result: "Reminder delivered" };
      }
      case "task_digest": {
        const bounds = localDayBounds(settings.timezone);
        const overdue = s.tasks.list({ view: "overdue", limit: 20 });
        const today = s.tasks.list({ view: "today", dayStart: bounds.start, dayEnd: bounds.end, limit: 20 }).filter((t) => !overdue.some((o) => o.id === t.id));
        const open = s.tasks.list({ status: "open", limit: 200 }).length;
        const line = (t: { title: string; due_at: string | null; priority: string }) => `- ${t.title}${t.due_at ? ` (due ${formatLocal(t.due_at, settings.timezone)})` : ""}`;
        const parts = [overdue.length ? `**Overdue**\n${overdue.map(line).join("\n")}` : "", today.length ? `**Today**\n${today.map(line).join("\n")}` : "", `${open} open tasks.`].filter(Boolean);
        s.notifications.create({ title: a.name, body: parts.join("\n\n"), automation_id: a.id });
        return { status: "success", result: "Digest delivered" };
      }
      case "agent_prompt": {
        if (!s.usage.canRunScheduledAi(settings.limits)) return { status: "skipped", result: "Budget reached" };
        let text = "";
        try {
          text = await this.runner(a.message, true).runScheduledPrompt(a.message);
        } catch (error) { throw error; }
        s.notifications.create({ title: a.name, body: text, automation_id: a.id });
        return { status: "success", result: text };
      }
    }
  }
}