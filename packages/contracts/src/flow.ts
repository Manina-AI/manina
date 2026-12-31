import { z } from "zod"
import { liveRecipe, type LiveRecipe } from "./live.ts"

/**
 * An intent as a list of steps (`manina intents run NAME --phase P`): the inputs it takes, the screen it starts
 * from, and named phases of steps, one of which a person approves before the phases after it run. Kept on this
 * computer only for now: the account's intents do not carry it.
 */
export type FlowStep =
  | { do: "run"; goal: string; steps?: string; maxSteps?: number; check?: string }
  | { do: "tap"; what: string; check?: string; tries?: number; once?: boolean; optional?: boolean; then?: FlowStep; final?: boolean }
  | { do: "see"; what: string; check?: string; tries?: number; optional?: boolean }
  | { do: "type"; text: string; check?: string }
  | { do: "paste"; text: string; check?: string }
  | { do: "use"; intent: string; phase: string }
  /** A live recipe (live.ts): two pointers kept on what the model finds, until its `until` shows or for `seconds`. */
  | { do: "live"; recipe: LiveRecipe; seconds?: number }

const what = z.string().trim().min(1).max(200)
const check = what.optional()
const tries = z.number().int().min(1).max(10).optional()
const name = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "a name is letters, digits, - or _")

export const flowStep: z.ZodType<FlowStep> = z.lazy(() =>
  z.discriminatedUnion("do", [
    z.object({ do: z.literal("run"), goal: z.string().trim().min(1).max(1000), steps: z.string().max(4000).optional(), maxSteps: z.number().int().min(1).max(50).optional(), check }).strict(),
    z.object({ do: z.literal("tap"), what, check, tries, once: z.boolean().optional(), optional: z.boolean().optional(), then: flowStep.optional(), final: z.boolean().optional() }).strict(),
    z.object({ do: z.literal("see"), what, check, tries, optional: z.boolean().optional() }).strict(),
    z.object({ do: z.literal("type"), text: z.string().min(1).max(2000), check }).strict(),
    z.object({ do: z.literal("paste"), text: z.string().min(1).max(2000), check }).strict(),
    z.object({ do: z.literal("use"), intent: z.string().min(1), phase: name }).strict(),
    z.object({ do: z.literal("live"), recipe: liveRecipe, seconds: z.number().positive().optional() }).strict(),
  ]),
)

/** `{{name}}` in a step's text. */
export const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g

/** The texts of a step that take `{{input}}`, with the step it hands on to. */
export const stepTexts = (step: FlowStep): string[] =>
  step.do === "run" ? [step.goal, step.steps ?? "", step.check ?? ""] : step.do === "type" || step.do === "paste" ? [step.text, step.check ?? ""] : step.do === "use" || step.do === "live" ? [] : [step.what, step.check ?? "", ...(step.do === "tap" && step.then ? stepTexts(step.then) : [])]

const finals = (step: FlowStep): boolean => step.do === "tap" && (Boolean(step.final) || (step.then ? finals(step.then) : false))

export const flowSchema = z
  .object({
    version: z.literal(1),
    inputs: z.record(name, z.object({ type: z.enum(["text", "file"]), max: z.number().int().min(1).optional(), optional: z.boolean().optional() }).strict()).default({}),
    start: z.object({ app: z.string().trim().min(1).max(100), home: what.optional() }).strict().optional(),
    phases: z.record(name, z.array(flowStep).min(1)).refine((phases) => Object.keys(phases).length > 0, "a flow has at least one phase"),
    approval: name.optional(),
  })
  .strict()
  .superRefine((flow, ctx) => {
    const names = Object.keys(flow.phases)
    const approved = flow.approval === undefined ? -1 : names.indexOf(flow.approval)
    if (flow.approval !== undefined && approved < 0) ctx.addIssue({ code: "custom", path: ["approval"], message: `approval names no phase: "${flow.approval}"` })
    names.forEach((phase, at) => {
      flow.phases[phase]!.forEach((step, n) => {
        const path = ["phases", phase, n]
        // A publish, send or payment: only after a person approved the phase before it.
        if (finals(step) && (approved < 0 || at <= approved)) ctx.addIssue({ code: "custom", path, message: "a final step goes only in a phase after the approval phase" })
        if (step.do === "tap" && step.then && step.check) ctx.addIssue({ code: "custom", path, message: "a tap with then is checked by its then step: give the check there" })
        // A flow runs with no one watching: a live step in it has an end of its own.
        for (let live: FlowStep | undefined = step; live; live = live.do === "tap" ? live.then : undefined) {
          if (live.do === "live" && live.seconds === undefined && !live.recipe.until) ctx.addIssue({ code: "custom", path, message: "a live step needs `seconds`, or an `until` in its recipe: it would never end" })
        }
        for (const text of stepTexts(step)) {
          for (const [, input] of text.matchAll(PLACEHOLDER)) if (!flow.inputs[input!]) ctx.addIssue({ code: "custom", path, message: `{{${input}}} is no input of this flow` })
        }
      })
    })
  })
export type Flow = z.infer<typeof flowSchema>
