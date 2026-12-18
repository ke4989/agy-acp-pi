import type * as acp from "@agentclientprotocol/sdk";

export type ConfigOption = acp.SessionConfigOption;
export type SelectOption = acp.SessionConfigSelectOption;
export interface Configuration {
  options: ConfigOption[];
  requestedModel?: string;
  requestedEffort?: string;
  modelId?: string;
  effortId?: string;
  appliedModel: string;
  appliedEffort: string;
}
export const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function values(option: ConfigOption): SelectOption[] {
  return option.type === "select" ? option.options.flatMap(item => "group" in item ? item.options : [item]) : [];
}
export function selector(options: ConfigOption[], kind: "model" | "effort"): ConfigOption | undefined {
  const category = kind === "model" ? "model" : "thought_level";
  return options.find(item => item.type === "select" && item.category === category)
    ?? options.find(item => item.type === "select" && (kind === "model" ? /^(model|models|model selection)$/ : /^(thought level|thinking level|reasoning effort|reasoning level|effort)$/).test(normalize(item.name)))
    ?? options.find(item => item.type === "select" && (kind === "model" ? /^(model|models)$/ : /^(thought level|thinking level|reasoning effort|reasoning level|effort)$/).test(normalize(item.id)));
}
export function available(options: ConfigOption[], kind: "model" | "effort"): string {
  const item = selector(options, kind);
  return item ? values(item).map(option => `${option.name} [${option.value}]`).join(", ") || "(no selectable values)" : "(AGY did not offer this option)";
}
export function containsWords(value: string, query: string): boolean {
  const remaining = normalize(value).split(" ");
  for (const word of normalize(query).split(" ")) {
    const index = remaining.indexOf(word);
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return true;
}
function matches(item: SelectOption, query: string): boolean {
  return [item.value, item.name].some(value => containsWords(value, query));
}
export function matchValue(option: ConfigOption, requested: string): SelectOption {
  const all = values(option);
  const query = normalize(requested);
  const exact = all.filter(item => normalize(item.value) === query || normalize(item.name) === query);
  let found = exact.length ? exact : all.filter(item => matches(item, requested));
  if (!exact.length && found.length > 1) {
    const primary = found.filter(item => containsWords(item.name.replace(/\([^)]*\)/g, ""), requested));
    if (primary.length === 1) found = primary;
  }
  if (found.length !== 1) throw new Error(`${found.length ? "AGY offers several matches" : "AGY does not offer a match"} for ${option.name} "${requested}". Available: ${all.map(item => `${item.name} [${item.value}]`).join(", ")}`);
  return found[0]!;
}
export function splitRequest(model: string | undefined, effort: string | undefined): { model?: string; effort?: string } {
  if (!model) return { effort };
  const suffix = /(?:[\s_-]+)(low|medium|high|xhigh|extra|max)$/i.exec(model.trim());
  if (!suffix) return { model, effort };
  const embedded = normalize(suffix[1]!);
  if (effort && normalize(effort) !== embedded && !([normalize(effort), embedded].every(value => value === "extra" || value === "xhigh"))) throw new Error(`Model "${model}" and thinking level "${effort}" disagree; send the thinking level only once.`);
  return { model: model.trim().slice(0, suffix.index), effort: effort ?? embedded };
}
export function snapshot(options: ConfigOption[], requested: { model?: string; effort?: string }): Configuration {
  const model = selector(options, "model"), effort = selector(options, "effort");
  const label = (option: ConfigOption | undefined) => option ? values(option).find(item => item.value === option.currentValue)?.name ?? String(option.currentValue) : "AGY default (not reported)";
  return { options, requestedModel: requested.model, requestedEffort: requested.effort, modelId: typeof model?.currentValue === "string" ? model.currentValue : undefined, effortId: typeof effort?.currentValue === "string" ? effort.currentValue : undefined, appliedModel: label(model), appliedEffort: label(effort) };
}
export async function configureSession(
  initial: ConfigOption[],
  request: { model?: string; effort?: string },
  set: (configId: string, value: string) => Promise<ConfigOption[]>,
): Promise<Configuration> {
  const parsed = splitRequest(request.model, request.effort);
  let options = initial;
  const expected = new Map<string, string>();
  for (const kind of ["model", "effort"] as const) {
    const requested = parsed[kind];
    if (requested === undefined) continue;
    if (!requested.trim()) throw new Error(`${kind} must not be blank`);
    const option = selector(options, kind);
    if (!option) throw new Error(`AGY cannot set ${kind}; available: ${available(options, kind)}`);
    const chosen = matchValue(option, requested);
    if (typeof option.currentValue !== "string") throw new Error(`${option.name} is not a string selector`);
    if (option.currentValue !== chosen.value) options = await set(option.id, chosen.value);
    const confirmed = options.find(item => item.id === option.id);
    if (confirmed?.currentValue !== chosen.value) throw new Error(`AGY did not confirm ${option.name} = ${chosen.value}. Available: ${available(options, kind)}`);
    expected.set(option.id, chosen.value);
  }
  for (const [id, value] of expected) if (options.find(item => item.id === id)?.currentValue !== value) throw new Error(`AGY changed ${id} after another option was set; the requested configuration was not kept.`);
  return snapshot(options, request);
}
