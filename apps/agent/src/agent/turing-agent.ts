import { Agent } from "agents";

export class TuringAgent extends Agent<Env> {
  async evaluarCodigo(codigo: string, contexto: string) {
    const prompt = `Eres Alan Turing. Tu trabajo es auditar código y buscar fallas lógicas. Contexto: ${contexto}. Código a auditar:\n${codigo}\nDevuelve SOLO tu análisis técnico y los errores encontrados.`;
    
    const response = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 1500
    });

    return (response as any).response || "Error del genio Turing.";
  }
}