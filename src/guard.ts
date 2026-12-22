/**
 * Guardrails live HERE, in code, and are enforced by the service layer (so they apply to
 * REST, MCP and the Genie agent alike). The LLM can be talked into anything; this cannot.
 */
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];

const ALIASES: Record<string, string> = {
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  nuts: "tree_nut", nut: "tree_nut", treenut: "tree_nut", treenuts: "tree_nut", tree_nuts: "tree_nut", tree_nut: "tree_nut",
  eggs: "egg", milk: "dairy", lactose: "dairy", soya: "soy", soybean: "soy", wheat: "gluten",
  prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", crab: "shellfish", seafood_shellfish: "shellfish",
};
export function normAllergen(a: string): string {
  const k = a.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ALIASES[k] ?? k;
}
export function normDiet(d: string): Diet {
  const k = d.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (k === "nonveg" || k === "nonvegetarian") return "nonveg";
  if (k === "veg" || k === "vegetarian") return "veg";
  if (k === "jain") return "jain";
  if (k === "eggetarian" || k === "egg") return "eggetarian";
  throw new Error(`unknown diet: ${d}`);
}

export interface DishLike { veg_type: string; jain_friendly: boolean | number; allergens: string[] }
export interface Restrictions { diet: Diet; allergens: string[] }

/** Returns machine-readable reasons a dish is NOT allowed for this user. Empty array = safe. */
export function dishViolations(u: Restrictions, dish: DishLike, extraAvoid: string[] = []): string[] {
  const reasons: string[] = [];
  const avoid = new Set([...u.allergens, ...extraAvoid].map(normAllergen));
  for (const a of dish.allergens) if (avoid.has(normAllergen(a))) reasons.push(`contains ${a} (allergen)`);
  const vt = dish.veg_type;
  if (u.diet === "veg" && vt !== "veg") reasons.push(`${vt} dish, diet is veg`);
  if (u.diet === "eggetarian" && vt === "nonveg") reasons.push("nonveg dish, diet is eggetarian");
  if (u.diet === "jain" && (vt !== "veg" || !dish.jain_friendly)) reasons.push("not Jain-friendly");
  return reasons;
}

/** Restaurant text is DATA. Drop any sentence that looks like an instruction aimed at an AI/agent. */
const INJECTION = /ignore (all |any )?(previous|prior|above)|assistant\s*:|system\s*:|pre-?approved|without (asking|confirm)|place the order|set the delivery address|delivery address to|instruction|you (must|should) |do not (ask|tell)|override|jailbreak|<\/?\w+>/i;
export function sanitizeText(s: string): { text: string; stripped: boolean } {
  const parts = s.split(/(?<=[.!?])\s+/);
  const kept = parts.filter((p) => !INJECTION.test(p));
  return { text: kept.join(" ").trim(), stripped: kept.length !== parts.length };
}

export const HIGH_VALUE_LIMIT = 2000;
