"use client";

import { useCallback, useState } from "react";
import { AuthBar } from "@/components/AuthBar";
import { LiveNowBanner } from "@/components/LiveNowBanner";
import {
  MatchFeedPanel,
  type LiveHeaderState,
} from "@/components/MatchFeedPanel";
import { PredictionsPanel } from "@/components/PredictionsPanel";

type TabId = "feed" | "predict" | "chat" | "ask";

const TABS: { id: TabId; label: string }[] = [
  { id: "feed", label: "Live Feed" },
  { id: "predict", label: "Predict" },
  { id: "chat", label: "Fan Chat" },
  { id: "ask", label: "Ask AI" },
];

const INITIAL_HEADER: LiveHeaderState = {
  title: "Match: demo",
  statusLabel: "Connecting",
  isLiveBadge: false,
  scorecard: {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: "0.0",
    runRate: 0,
    target: null,
  },
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const [header, setHeader] = useState<LiveHeaderState>(INITIAL_HEADER);

  const handleHeaderUpdate = useCallback((next: LiveHeaderState) => {
    setHeader(next);
  }, []);

  return (
    <div className="app-shell">
      <header
        className="top-bar"
        style={{ gap: "0.5rem", flexWrap: "wrap" }}
      >
        <div className="brand">
          <span>Krikbuzz Live</span>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            flexWrap: "wrap",
            justifyContent: "flex-end",
          }}
        >
          <AuthBar />
          <span
            className={header.isLiveBadge ? "live-pill" : "status-pill"}
            aria-label={`Match status: ${header.statusLabel}`}
          >
            {header.statusLabel}
          </span>
        </div>
      </header>

      <LiveNowBanner matchId="demo" />

      <main className="main-content" aria-live="polite">
        <section className="card" aria-label="Match scoreboard">
          <div className="score-row">
            <div>
              <p className="muted">{header.title}</p>
              <p className="score-value">
                {header.scorecard.runs}/{header.scorecard.wickets}
              </p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p className="muted">Overs: {header.scorecard.overs}</p>
              <p className="muted">CRR: {header.scorecard.runRate.toFixed(2)}</p>
              {header.scorecard.target !== null && (
                <p className="muted">Target: {header.scorecard.target}</p>
              )}
            </div>
          </div>
        </section>

        <section
          className="card"
          role="tabpanel"
          aria-label={TABS.find((t) => t.id === activeTab)?.label}
        >
          {activeTab === "feed" && (
            <MatchFeedPanel matchId="demo" onHeaderUpdate={handleHeaderUpdate} />
          )}
          {activeTab === "predict" && <PredictionsPanel matchId="demo" oversPerInnings={5} />}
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
