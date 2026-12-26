export type ChargeOutcome = 'paid' | 'terminal_failure' | 'unconfirmed';

const TERMINAL_FAILURE_STATUSES = new Set(['failed', 'expired', 'reversed']);

/** Classify an Omise charge without treating an ambiguous response as a failure. */
export function classifyChargeOutcome(
  status: unknown,
  paid: unknown,
  reversed?: unknown,
): ChargeOutcome {
  if (status === 'successful' && paid === true && reversed !== true) return 'paid';
  if (reversed === true) return 'terminal_failure';
  if (paid !== true && typeof status === 'string' && TERMINAL_FAILURE_STATUSES.has(status)) {
    return 'terminal_failure';
  }
  return 'unconfirmed';
}
