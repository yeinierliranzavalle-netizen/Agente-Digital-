import { Agent } from "agents";

export class SandboxAgent extends Agent<Env> {
  async ejecutarEnGitHub(code: string, language: string) {
    // 1. Disparar el workflow
    const dispatchUrl = `https://api.github.com/repos/yeinierliranzavalle-netizen/Nexus-Core/actions/workflows/sandbox.yml/dispatches`;
    const dispatchRes = await fetch(dispatchUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.env.GITHUB_TOKEN}`,
        "Accept": "application/vnd.github+json",
        "User-Agent": "Ayanokoji-Sandbox"
      },
      body: JSON.stringify({
        ref: "main",
        inputs: { codigo: code, lenguaje: language }
      })
    });

    if (!dispatchRes.ok) return { error: "Fallo al invocar GitHub Actions." };

    // 2. Esperar un momento para que el run se registre
    await new Promise(r => setTimeout(r, 5000));

    // 3. Obtener el último run
    const runsUrl = `https://api.github.com/repos/yeinierliranzavalle-netizen/Nexus-Core/actions/runs?per_page=1`;
    const runsRes = await fetch(runsUrl, {
      headers: { "Authorization": `Bearer ${this.env.GITHUB_TOKEN}`, "User-Agent": "Ayanokoji-Sandbox" }
    });
    const runsData = await runsRes.json();
    const runId = runsData.workflow_runs[0]?.id;

    if (!runId) return { error: "No se encontró la ejecución del sandbox." };

    // 4. Polling para esperar el resultado (máximo 60 segundos)
    let intentos = 0;
    while (intentos < 12) {
      await new Promise(r => setTimeout(r, 5000));
      const statusRes = await fetch(`https://api.github.com/repos/yeinierliranzavalle-netizen/Nexus-Core/actions/runs/${runId}`, {
        headers: { "Authorization": `Bearer ${this.env.GITHUB_TOKEN}`, "User-Agent": "Ayanokoji-Sandbox" }
      });
      const statusData = await statusRes.json();
      
      if (statusData.status === "completed") {
        return { 
          exito: statusData.conclusion === "success", 
          url: statusData.html_url,
          logs: `Código ejecutado. Conclusión: ${statusData.conclusion}. Revisa los logs en el enlace.`
        };
      }
      intentos++;
    }
    
    return { error: "Timeout esperando el sandbox de GitHub." };
  }
}