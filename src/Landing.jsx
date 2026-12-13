import React from 'react'
import Brand from './Brand.jsx'
import './landing.css'

export default function Landing({ hasSession, onContinue, onStart, onHome, checking, unavailable, onReconnect, starting, startError, sessionMessage }) {
  return <div className="landing">
    <header className="landing-header">
      <Brand className="landing-brand" onHome={onHome} />
      <a className="landing-source" href="https://github.com/denelbjohn18/agent-safe-rollout-console" target="_blank" rel="noopener noreferrer">
        GitHub <span aria-hidden="true">↗</span>
      </a>
    </header>

    <main className="landing-main">
      <section className="landing-intro" aria-labelledby="landing-title">
        <h1 id="landing-title" data-stage-heading tabIndex={-1}>Your agent spots <span>simulated release errors</span> and asks you to approve a pause.</h1>
        <p>You’re on call for Checkout. A new version has reached its first customers, and failed requests are climbing. You need to decide whether the update should reach more people.</p>
        <p>The Agent-Safe Rollout Console shows the agent’s pause request, the numbers behind it, and what a pause would change. You approve or decline. The agent can pause the update only with your approval, and History records what happened.</p>
      </section>

      <div className="landing-explanations">
        <section className="landing-explanation" aria-labelledby="landing-demo-title">
          <h2 id="landing-demo-title">How the demo works</h2>
          <p>Choose Checkout’s simulated error rate and request count, then select <strong>Run demo agent</strong>. See whether the agent recommends continuing, needs more requests, or asks to pause.</p>
          <p>If you approve a request, select <strong>Run agent to pause</strong>. The new version keeps serving the same share of requests.</p>
        </section>

        <section className="landing-explanation" aria-labelledby="landing-release-title">
          <h2 id="landing-release-title">In a real release</h2>
          <p>The agent would read live request and error counts for each version from the team’s monitoring tools. Once it has enough data, it could flag a new version that crosses the team’s error limit and show the reviewer the numbers for both versions.</p>
          <p>With approval, the agent would tell the deployment system to stop expanding the rollout. That limits how many customers get the new version while engineers investigate the failures.</p>
        </section>
      </div>

      <div className="landing-access">
        {hasSession ? <button className="landing-primary landing-start" type="button" onClick={onContinue}>
          Continue Agent Demo <span aria-hidden="true">→</span>
        </button> : checking ? <p className="landing-feedback" role="status">Checking for an active demo…</p> : unavailable ?
          <><button className="landing-primary" type="button" onClick={onReconnect}>Reconnect to demo</button>
          <p className="landing-feedback" role="status">The demo is temporarily unavailable.</p></> : <>
          <button className="landing-primary landing-start" type="button" disabled={starting} onClick={onStart}>
            {starting ? 'Starting demo…' : <>Try the demo <span aria-hidden="true">→</span></>}
          </button>
          {startError && <p className="landing-feedback landing-error" role="alert">{startError}</p>}
          {sessionMessage && <p className="landing-feedback" role="status">{sessionMessage}</p>}
        </>}
      </div>
    </main>
  </div>
}
