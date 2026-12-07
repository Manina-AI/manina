// One action on the phone, as it goes into what has happened: a card with its number, the verb in a colour of its
// own, what it was done to and how long it took. Narrower than CARD_COLUMNS, the card would crowd and break, so
// the action is one line in columns instead.

import { Box, Text } from "ink"
import { stepParts } from "@manina/client"
import type { Step } from "@manina/contracts"
import { gray, ink, signal, type Tone } from "../theme.ts"

export const CARD_COLUMNS = 80

/** Which signal colours a verb: touching the screen, typing, moving it; anything else stays plain. */
const VERB_TONE: Record<string, Tone> = { tap: "act", click: "act", long_press: "act", press: "act", type: "info", input: "info", swipe: "accent", scroll: "accent", drag: "accent", swipe_up: "accent", swipe_down: "accent" }

export function StepLine({ step, columns }: { step: Step; columns: number }) {
  const s = stepParts(step)
  // Terminal cells, rather than UTF-16 units: a CJK character occupies two columns.
  const verb = s.verb + " ".repeat(Math.max(1, (columns >= 60 ? 12 : 1) - Bun.stringWidth(s.verb)))
  const target = s.target + " ".repeat(Math.max(1, (columns >= 60 ? 37 : 1) - Bun.stringWidth(s.target)))
  return (
    <Text>
      {"  "}
      <Text dimColor>{s.n}</Text>
      {"  "}
      <Text color={VERB_TONE[s.verb] ? signal(VERB_TONE[s.verb]!) : undefined}>{verb}</Text>
      {target}
      <Text dimColor>{s.time}</Text>
    </Text>
  )
}

export function StepCard({ step, columns }: { step: Step; columns: number }) {
  if (columns < CARD_COLUMNS) return <StepLine step={step} columns={columns} />
  const s = stepParts(step)
  const tone = VERB_TONE[s.verb]
  return (
    <Box marginLeft={2} width={Math.min(columns - 4, 96)} borderStyle="round" borderColor={ink(gray.border)} paddingX={1}>
      <Box width={4} flexShrink={0}>
        <Text dimColor>{s.n}</Text>
      </Box>
      <Box width={12} flexShrink={0}>
        <Text bold color={tone ? signal(tone) : undefined}>
          {s.verb}
        </Text>
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate-end">{s.target}</Text>
      </Box>
      <Box flexShrink={0} marginLeft={2}>
        <Text dimColor>{s.time}</Text>
      </Box>
    </Box>
  )
}
