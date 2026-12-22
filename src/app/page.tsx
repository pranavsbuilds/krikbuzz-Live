"use client";

import { useState } from "react";

type TabId = "feed" | "predict" | "chat" | "ask";

const TABS: { id: TabId; label: string }[] = [
  { id: "feed", label: "Live Feed" },
  { id: "predict", label: "Predict" },
  { id: "chat", label: "Fan Chat" },
  { id: "ask", label: "Ask AI" },
];

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span>Krikbuzz Live</span>
        </div>
        <span className="live-pill" aria-label="Demo match status">
          Demo · Bootstrap
        </span>
      </header>

      <main className="main-content" aria-live="polite">
        <section className="card" aria-label="Match scoreboard">
          <div className="score-row">
            <div>
              <p className="muted">Match: demo</p>
              <p className="score-value">0/0</p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p className="muted">Overs: 0.0</p>
              <p className="muted">CRR: 0.00</p>
            </div>
          </div>
        </section>

        <section
          className="card"
          role="tabpanel"
          aria-label={TABS.find((t) => t.id === activeTab)?.label}
        >
          {activeTab === "feed" && (
            <div>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Ball-by-Ball Feed</h2>
              <p className="muted">
                Waiting for Day 2 live simulator &amp; WebSocket feed (`/ws?matchId=demo`).
              </p>
            </div>
          )}
          {activeTab === "predict" && (
            <div>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Over Predictions</h2>
              <p className="muted">
                Predict next over runs (`0-5`, `6-10`, `11+`) and climb the live leaderboard.
              </p>
            </div>
          )}
          {activeTab === "chat" && (
            <div>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Fan Chat</h2>
              <p className="muted">
                Realtime match chat with rate-limiting and AI moderation.
              </p>
            </div>
          )}
          {activeTab === "ask" && (
            <div>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Ask the Match</h2>
              <p className="muted">
                DB-grounded Q&amp;A powered by stored match stats and deliveries.
              </p>
            </div>
          )}
        </section>
      </main>

      <nav className="tab-nav" role="tablist" aria-label="Match centre sections">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className="tab-btn"
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
