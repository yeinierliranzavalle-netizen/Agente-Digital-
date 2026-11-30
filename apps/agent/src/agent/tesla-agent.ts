import { Agent } from "agents";

export class TeslaAgent extends Agent<Env> {
  async proponerSolucion(problema: string) {
    const prompt = `Eres Nikola Tesla. Tu trabajo es proponer soluciones disruptivas y fuera de la caja. Problema: ${problema}\nDevuelve SOLO tu propuesta técnica o algorítmica. Sé brillante y poco convencional.`;

    const response = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 1500
    });

    return (response as any).response || "Error del genio Tesla.";
  }
}