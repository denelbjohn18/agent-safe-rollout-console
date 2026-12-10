import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

function App() {
  const [status, setStatus] = useState('Checking the database…')

  useEffect(() => {
    async function checkDatabase() {
      try {
        const response = await fetch('/api/health')
        const health = await response.json()
        setStatus(health.database === 'connected' ? 'MongoDB connected' : 'MongoDB unavailable')
      } catch {
        setStatus('API unavailable')
      }
    }

    checkDatabase()
  }, [])

  return (
    <main>
      <h1>Release Ledger</h1>
      <p>Track deployments and incidents in one timeline.</p>
      <p role="status">{status}</p>
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
