export function createWorkspace({ id = 'local-demo', now = new Date() } = {}) {
  return {
    _id: id,
    createdAt: now,
    expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    rollouts: [
      {
        id: 'checkout-r42',
        service: 'Checkout',
        candidateVersion: 'v42',
        stableVersion: 'v41',
        state: 'rolling',
        trafficPercent: 10,
        revision: 1,
        ci: { verdict: 'passed', checkedAt: now },
        metrics: {
          windowMinutes: 5,
          candidateErrorRate: 5.2,
          stableErrorRate: 0.4,
        },
      },
      {
        id: 'billing-r17',
        service: 'Billing',
        candidateVersion: 'v17',
        stableVersion: 'v16',
        state: 'rolling',
        trafficPercent: 25,
        revision: 1,
        ci: { verdict: 'passed', checkedAt: now },
        metrics: {
          windowMinutes: 5,
          candidateErrorRate: 0.3,
          stableErrorRate: 0.2,
        },
      },
    ],
    observations: [],
    pauseRequests: [],
    auditEvents: [],
  }
}
