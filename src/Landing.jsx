import React, { useEffect, useRef, useState } from 'react'
import Brand from './Brand.jsx'
import './landing.css'

export default function Landing({ signedIn, onContinue, onHome, checking, unavailable, onReconnect, accessCode, onAccessCodeChange, onSubmit, busy, signInError, authMessage }) {
  const [showAccess, setShowAccess] = useState(false)
  const inputRef = useRef(null)
  const accessVisible = showAccess || Boolean(authMessage)

  useEffect(() => {
    if (accessVisible && !signedIn && !checking && !unavailable) inputRef.current?.focus()
  }, [accessVisible, signedIn, checking, unavailable])

  return <div className="landing">
    <header className="landing-header">
      <Brand className="landing-brand" onHome={onHome} />
      <a className="landing-source" href="https://github.com/denelbjohn18/agent-safe-rollout-console">
        GitHub <span aria-hidden="true">↗</span>
      </a>
    </header>

    <main className="landing-main">
      <section className="landing-intro" aria-labelledby="landing-title">
        <h1 id="landing-title" data-stage-heading tabIndex={-1}>Your agent spots release errors <span>in real time</span> and asks you to approve a pause.</h1>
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

      <div id="reviewer-access" className="landing-access">
        {signedIn ? <button className="landing-primary landing-start" type="button" onClick={onContinue}>
          Continue Agent Demo <span aria-hidden="true">→</span>
        </button> : checking ? <p className="landing-feedback" role="status">Checking for an active demo…</p> : unavailable ?
          <><button className="landing-primary" type="button" onClick={onReconnect}>Reconnect to demo</button>
          <p className="landing-feedback" role="status">The demo is temporarily unavailable.</p></> : accessVisible ?
          <form className="landing-form" onSubmit={onSubmit}>
            <label htmlFor="demo-access-code">Demo access code</label>
            <div className="landing-form-controls">
              <input id="demo-access-code" ref={inputRef} type="password" value={accessCode} required
                onChange={(event) => onAccessCodeChange(event.target.value)} autoComplete="off"
                spellCheck={false} maxLength={2000} disabled={Boolean(busy)} aria-invalid={Boolean(signInError)}
                aria-describedby={signInError ? 'landing-signin-error' : undefined} />
              <button className="landing-primary" type="submit" disabled={Boolean(busy) || !accessCode.trim()}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </div>
            {signInError && <p id="landing-signin-error" className="landing-feedback landing-error" role="alert">{signInError}</p>}
          </form> :
          <button className="landing-primary landing-start" type="button" aria-controls="reviewer-access"
            onClick={() => setShowAccess(true)}>
            Try the demo <span aria-hidden="true">→</span>
          </button>}
        {!signedIn && authMessage && <p className="landing-feedback" role="status">{authMessage}</p>}
      </div>
    </main>
  </div>
}
