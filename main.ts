// Entrypoint for the six-hour paper sprint bot.
//
// The platform harness speaks to this process over stdin and
// stdout, so this file stays intentionally thin: it validates
// the documented risk posture, then hands control to the real
// strategy in strategy.ts. Keeping the wiring separate from
// the trading logic means the strategy can be reviewed (and
// unit-checked) without the protocol plumbing in the way.
//
// Nothing here writes to stdout directly. The harness owns
// that channel for protocol frames, and a stray log line
// would corrupt the stream, so diagnostics go to stderr and
// only when explicitly requested through the environment.

import { run } from './strategy.ts';
import { RISK_NOTES } from './risk-notes.ts';

if (RISK_NOTES.horizonHours !== 6) {
  throw new Error('risk notes out of sync with the sprint horizon');
}

if (process.env.BOT_DEBUG === '1') {
  console.error(`starting paper sprint: ${RISK_NOTES.objective}`);
}

await run();
