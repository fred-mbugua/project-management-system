/**
 * Simulated payments ("Simulate payment", sandbox self-confirmation, made-up references)
 * settle invoices and subscriptions without any money moving. They exist for local
 * development only and are never honoured when NODE_ENV is production, whatever the
 * gateway's own sandbox/live setting says.
 */
export function simulatedPaymentsAllowed(): boolean {
  return process.env.NODE_ENV !== 'production';
}
