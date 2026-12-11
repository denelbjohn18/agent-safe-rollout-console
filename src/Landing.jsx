import React, { useEffect, useRef, useState } from 'react'
import './landing.css'

export default function Landing({ checking, unavailable, onReconnect, accessCode, onAccessCodeChange, onSubmit, busy, signInError, authMessage }) {
  const [showAccess, setShowAccess] = useState(Boolean(authMessage))
  const inputRef = useRef(null)

  useEffect(() => {
    if (showAccess && !checking) inputRef.current?.focus()
  }, [showAccess, checking])

  return <div className="landing">
    <header className="landing-header">
      <div className="landing-brand">
        <span className="landing-mark" aria-hidden="true"><i /><i /><i /></span>
        <span>Agent-Safe Rollout Console</span>
      </div>
      <a className="landing-source" href="https://github.com/denelbjohn18/agent-safe-rollout-console">
        GitHub <span aria-hidden="true">↗</span>
      </a>
    </header>

    <main className="landing-main">
      <section className="landing-intro" aria-labelledby="landing-title">
        <div className="landing-headline">
          <h1 id="landing-title">AI requests a pause.<br />You decide.</h1>
        </div>
        <div className="landing-entry">
          <p>When errors rise during a rollout, an AI agent can request a pause. You review the evidence and decide whether it can act.</p>
          <div id="reviewer-access">
            {checking ? <p className="landing-feedback" role="status">Checking for an active demo…</p> : unavailable ?
              <><button className="landing-primary" onClick={onReconnect}>Reconnect to demo</button>
              <p className="landing-feedback" role="status">The demo is temporarily unavailable.</p></> : showAccess ?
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
                Start guided demo <span aria-hidden="true">→</span>
              </button>}
            {authMessage && <p className="landing-feedback" role="status">{authMessage}</p>}
          </div>
        </div>
      </section>

      <figure className="landing-preview">
        <figcaption className="landing-preview-caption">
          <span>How a pause happens</span>
          <span>Checkout · Simulated rollout</span>
        </figcaption>
        <ol className="landing-flow">
          <li className="landing-flow-cell">
            <span className="landing-flow-role">Agent</span>
            <div className="landing-flow-signal landing-signal-agent" aria-hidden="true">
              <span /><span /><span /><span /><span />
            </div>
            <h2>Requests a pause</h2>
            <p>New version errors 5.2% · Stable 0.4%</p>
          </li>
          <li className="landing-flow-cell">
            <span className="landing-flow-role">Reviewer</span>
            <div className="landing-flow-signal landing-signal-review" aria-hidden="true"><span /></div>
            <h2>Approves the request</h2>
            <p>Only a reviewer can approve the change.</p>
          </li>
          <li className="landing-flow-cell">
            <span className="landing-flow-role">Rollout</span>
            <div className="landing-flow-signal landing-signal-rollout" aria-hidden="true"><span /><span /></div>
            <h2>Pauses at 10%</h2>
            <p>The agent applies the approved pause once.</p>
          </li>
        </ol>
      </figure>
    </main>
  </div>
}
