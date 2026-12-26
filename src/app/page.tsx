"use client";

import { useState } from "react";
import { AuthBar } from "@/components/AuthBar";
import { LiveNowBanner } from "@/components/LiveNowBanner";
import { MatchFeedPanel } from "@/components/MatchFeedPanel";
import { MatchLiveProvider, useMatchLive } from "@/components/MatchLiveProvider";
import { PredictionsPanel } from "@/components/PredictionsPanel";

type TabId = "feed" | "predict" | "chat" | "ask";

const TABS: { id: TabId; label: string }[] = [
  { id: "feed", label: "Live Feed" },
  { id: "predict", label: "Predict" },
  { id: "chat", label: "Fan Chat" },
  { id: "ask", label: "Ask AI" },
];

function MatchCentreShell() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const { matchId, liveMatch, displayScorecard, headerState } = useMatchLive();

  return (
    <div className="app-shell">
      <header className="top-bar" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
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
            className={headerState.isLiveBadge ? "live-pill" : "status-pill"}
            aria-label={`Match status: ${headerState.statusLabel}`}
          >
            {headerState.statusLabel}
          </span>
        </div>
      </header>

      <LiveNowBanner onSelectFeed={() => setActiveTab("feed")} />

      <main className="main-content" aria-live="polite">
        <section className="card" aria-label="Match scoreboard">
          <div className="score-row">
            <div>
              <p className="muted">{headerState.title}</p>
              <p className="score-value">
                {displayScorecard.runs}/{displayScorecard.wickets}
              </p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p className="muted">Overs: {displayScorecard.overs}</p>
              <p className="muted">CRR: {displayScorecard.runRate.toFixed(2)}</p>
              {displayScorecard.target !== null && (
                <p className="muted">Target: {displayScorecard.target}</p>
              )}
            </div>
          </div>
        </section>

        <section
          className="card"
          role="tabpanel"
          aria-label={TABS.find((t) => t.id === activeTab)?.label}
        >
          {activeTab === "feed" && <MatchFeedPanel />}
          {activeTab === "predict" && (
            <PredictionsPanel
              matchId={matchId}
              oversPerInnings={liveMatch?.oversPerInnings}
            />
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

export default function HomePage() {
  return (
    <MatchLiveProvider matchId="demo">
      <MatchCentreShell />
    </MatchLiveProvider>
  );
}
