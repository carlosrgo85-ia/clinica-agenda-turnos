import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/prompts/system-prompt";

describe("una molestia no es una urgencia", () => {
  it("el prompt pide ofrecer la cita primero y derivar solo con señales graves o sin lugar", () => {
    const clinic = { name: "RL", country: "MX", serviceNoun: "tratamiento", escalationCriteria: "Dolor intenso, sangrado abundante." };
    const prompt = buildSystemPrompt(clinic as never, { esPrimeraVez: false, workingHours: [], seguros: [] } as never);
    expect(prompt).toContain("UNA MOLESTIA NO ES UNA URGENCIA");
    expect(prompt).toContain("NO lo derives");
    expect(prompt).toContain("NO hay un horario cercano");
  });
});
