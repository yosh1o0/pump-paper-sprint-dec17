// Risk rationale for the six-hour paper sprint.
//
// This contest window is short, so the strategy treats capital
// preservation as the first objective and upside capture as the
// second. A single oversized position in a thin launch can erase
// the gains from several careful trades, which is why position
// sizing stays deliberately modest even when momentum looks hot.
//
// Three ideas shaped the parameters used by strategy.ts:
//
// 1. Entry quality beats entry speed. Fresh launches often spike
//    on the first prints and then retrace hard, so waiting for a
//    confirming follow-through bar costs little and avoids the
//    worst of the opening noise.
//
// 2. Exits are planned before entries. Every position carries a
//    predefined invalidation level, and the bot leaves when that
//    level breaks instead of hoping for a recovery that may
//    never arrive inside a six-hour window.
//
// 3. Cash is a position too. When no setup clears the filters,
//    doing nothing is the correct trade; forcing activity in a
//    quiet tape only donates fees and slippage to the market.
//
// The constants below mirror those choices so a reviewer can see
// the intent without reverse-engineering magic numbers. They are
// documentation, not live configuration: strategy.ts owns the
// executable values, and this module exists so the reasoning is
// versioned next to the code it explains.

export const RISK_NOTES = {
  horizonHours: 6,
  objective: 'preserve-capital-then-capture-momentum',
  entryPrinciple: 'confirmation-over-speed',
  exitPrinciple: 'predefined-invalidation',
  idlePrinciple: 'cash-is-a-valid-position',
  sizingPrinciple: 'modest-size-in-thin-launches',
} as const;

export type RiskNotes = typeof RISK_NOTES;
