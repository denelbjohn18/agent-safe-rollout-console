export const STABLE_ERROR_RATE = 0.4
export const MINIMUM_REQUEST_COUNT = 1000
export const PAUSE_ERROR_RATE = 2.4
export const SAMPLE_WINDOW_MINUTES = 5
export const DEFAULT_CHECKOUT_SAMPLE = Object.freeze({
  candidateErrorRate: STABLE_ERROR_RATE,
  requestCount: MINIMUM_REQUEST_COUNT,
})

const formatCount = new Intl.NumberFormat('en-US')

export function isCheckoutSample(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const hasTraffic = Object.hasOwn(input, 'trafficPercent')
  if (Object.keys(input).length !== (hasTraffic ? 3 : 2)) return false
  const { candidateErrorRate, requestCount, trafficPercent } = input
  return Number.isFinite(candidateErrorRate) && candidateErrorRate >= 0 && candidateErrorRate <= 100
    && Number.isSafeInteger(requestCount) && requestCount >= 0
    && (!hasTraffic || (Number.isInteger(trafficPercent) && trafficPercent >= 0 && trafficPercent <= 100))
}

export function evaluateCheckoutSample({ candidateErrorRate, requestCount }) {
  if (requestCount < MINIMUM_REQUEST_COUNT) {
    return {
      recommendation: 'collect_more_data',
      reason: `${formatCount.format(requestCount)} requests observed. The demo requires at least ${formatCount.format(MINIMUM_REQUEST_COUNT)}.`,
    }
  }

  const reachedLimit = candidateErrorRate >= PAUSE_ERROR_RATE
  return {
    recommendation: reachedLimit ? 'recommend_pause' : 'continue',
    reason: `${candidateErrorRate}% is ${reachedLimit ? 'at or above' : 'below'} the ${PAUSE_ERROR_RATE}% pause limit.`,
  }
}
