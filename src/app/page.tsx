"use client";

import { useState } from "react";
import { AuthBar } from "@/components/AuthBar";
import { LiveNowBanner } from "@/components/LiveNowBanner";
import { MatchFeedPanel } from "@/components/MatchFeedPanel";
import { MatchLiveProvider, useMatchLive } from "@/components/MatchLiveProvider";
import { PredictionsPanel } from "@/components/PredictionsPanel";
import { FanChatPanel } from "@/components/FanChatPanel";
import { AskMatchPanel } from "@/components/AskMatchPanel";
import { TeamLogo } from "@/components/TeamLogo";

type TabId = "feed" | "predict" | "ask" | "chat";

const TABS: { id: TabId; label: string }[] = [
  { id: "feed", label: "Live" },
  { id: "predict", label: "Predict" },
  { id: "ask", label: "Ask" },
  { id: "chat", label: "Fan Chat" },
];

function MatchCentreShell() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const {
    matchId,
    season,
    liveMatch,
    watchState,
    heroTeams,
    finishedMatch,
    upNextFixture,
    displayScorecard,
    headerState,
    watchLive,
    followNewSeason,
    startReplay,
    watchFixture,
  } = useMatchLive();

  const oversTotal = liveMatch?.oversPerInnings ?? 5;
  const totalBalls = Math.max(1, oversTotal * 6);
  const isChase = displayScorecard.target !== null && displayScorecard.target > 0;
  const progressPct = isChase
    ? Math.min(100, Math.round((displayScorecard.runs / (displayScorecard.target ?? 1)) * 100))
    : Math.min(100, Math.round((displayScorecard.legalBalls / totalBalls) * 100));
  const progressLabel = isChase ? "Chase Progress" : "Innings Progress";
  const progressRight = isChase
    ? displayScorecard.runs >= (displayScorecard.target ?? 0)
      ? "Target reached"
      : `${Math.max(0, (displayScorecard.target ?? 0) - displayScorecard.runs)} needed`
    : `${displayScorecard.overs} / ${oversTotal} ov`;

  const winnerTeam = finishedMatch?.winnerTeam ?? null;
  const loserTeam = finishedMatch
    ? finishedMatch.winnerSide === "A"
      ? finishedMatch.teamB
      : finishedMatch.winnerSide === "B"
        ? finishedMatch.teamA
        : null
    : null;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <img
            src="/logo.svg"
            alt="Krikbuzz Live"
            width={32}
            height={32}
            className="brand-logo"
          />
          <span className="brand-wordmark">
            <span className="brand-name">Krikbuzz</span>
            <span className="brand-accent">Live</span>
          </span>
        </div>
        <div className="top-bar-actions">
          <AuthBar />
          <span
            className={headerState.isLiveBadge ? "live-pill" : "status-pill"}
            aria-label={`Match status: ${headerState.statusLabel}`}
          >
            {headerState.isLiveBadge && <span className="live-dot" aria-hidden="true" />}
            {headerState.statusLabel}
          </span>
        </div>
      </header>

      <LiveNowBanner onSelectFeed={() => setActiveTab("feed")} />

      <main className="main-content" aria-live="polite">
        {finishedMatch ? (
          <section className="hero-card hero-card-result" aria-label="Match result">
            <div className="hero-top">
              <div className="hero-match-meta">
                <p className="hero-kicker">
                  {finishedMatch.isFinal ? "Tournament Result" : "Match Result"}
                  {headerState.contextLabel ? ` · ${headerState.contextLabel}` : ""}
                </p>
                <p className="hero-title">{headerState.title}</p>
              </div>
              <span className="hero-result-pill">{headerState.statusLabel}</span>
            </div>

            <div className="hero-winner-stage">
              {winnerTeam && loserTeam ? (
                <div className="hero-winner-hierarchy">
                  <div className="hero-winner-crest-wrap">
                    <span className="hero-winner-tag">WINNER</span>
                    <TeamLogo team={winnerTeam.shortName} size="lg" className="hero-winner-logo" />
                    <span className="hero-winner-code">{winnerTeam.shortName}</span>
                  </div>
                  <div className="hero-winner-copy">
                    <h1 className="hero-winner-headline">{winnerTeam.name} Won</h1>
                    <p className="hero-winner-summary">{finishedMatch.resultSummary}</p>
                  </div>
                  <div className="hero-loser-wrap" aria-label={`Runner-up: ${loserTeam.name}`}>
                    <TeamLogo team={loserTeam.shortName} size="sm" className="hero-loser-logo" />
                    <span className="hero-loser-code">{loserTeam.shortName}</span>
                  </div>
                </div>
              ) : (
                <div className="hero-matchup">
                  <div className="hero-crests" aria-hidden="true">
                    <TeamLogo team={finishedMatch.teamA.shortName} size="md" />
                    <span className="hero-vs">vs</span>
                    <TeamLogo team={finishedMatch.teamB.shortName} size="md" />
                  </div>
                  <div className="hero-winner-copy">
                    <h1 className="hero-winner-headline">{headerState.title}</h1>
                    <p className="hero-winner-summary">{finishedMatch.resultSummary}</p>
                  </div>
                </div>
              )}
            </div>

            {(finishedMatch.innings1 || finishedMatch.innings2) && (
              <div className="hero-innings-row">
                {finishedMatch.innings1 && (
                  <span className="score-meta-pill">
                    <span className="score-meta-pill-label">Inn 1</span>
                    {finishedMatch.innings1.runs}/{finishedMatch.innings1.wickets} ({finishedMatch.innings1.overs})
                  </span>
                )}
                {finishedMatch.innings2 && (
                  <span className="score-meta-pill">
                    <span className="score-meta-pill-label">Inn 2</span>
                    {finishedMatch.innings2.runs}/{finishedMatch.innings2.wickets} ({finishedMatch.innings2.overs})
                  </span>
                )}
              </div>
            )}

            {upNextFixture && (
              <div className="hero-upnext-card" aria-label="Up next queued match">
                <div className="hero-upnext-left">
                  <span className="hero-upnext-tag">UP NEXT</span>
                  <div className="hero-upnext-teams">
                    <TeamLogo team={upNextFixture.teamA.shortName} size="sm" />
                    <span className="hero-upnext-names">
                      {upNextFixture.teamA.shortName} vs {upNextFixture.teamB.shortName}
                    </span>
                    <TeamLogo team={upNextFixture.teamB.shortName} size="sm" />
                  </div>
                  <span className="hero-upnext-meta">
                    {upNextFixture.seasonLabel} · {upNextFixture.roundLabel}
                  </span>
                </div>
                {upNextFixture.status === "live" && upNextFixture.cycle !== null ? (
                  <button
                    type="button"
                    className="hero-action-btn hero-action-btn-primary"
                    onClick={() => watchFixture(upNextFixture.fixture)}
                  >
                    Watch Now
                  </button>
                ) : (
                  <span className="hero-upnext-queued-pill">Queued</span>
                )}
              </div>
            )}

            <div className="hero-actions">
              {finishedMatch.cycle !== null && (
                <button
                  type="button"
                  className="hero-action-btn"
                  onClick={() => void startReplay(finishedMatch.cycle!, 0)}
                >
                  Replay Match
                </button>
              )}
              {watchState?.reason === "tournament_ended" && (
                <button
                  type="button"
                  className="hero-action-btn"
                  onClick={() => void followNewSeason()}
                >
                  Follow {season?.seasonLabel ?? "New Season"}
                </button>
              )}
              <button
                type="button"
                className="hero-action-btn hero-action-btn-primary"
                onClick={() => void watchLive()}
              >
                Watch Live
              </button>
            </div>
          </section>
        ) : (
          <section className="hero-card" aria-label="Match scoreboard">
            <div className="hero-top">
              <div className="hero-matchup">
                {heroTeams && (
                  <div className="hero-crests" aria-hidden="true">
                    <TeamLogo team={heroTeams.teamA.shortName} size="md" />
                    <span className="hero-vs">vs</span>
                    <TeamLogo team={heroTeams.teamB.shortName} size="md" />
                  </div>
                )}
                <div className="hero-match-meta">
                  <p className="hero-title">{headerState.title}</p>
                  {headerState.contextLabel && (
                    <p className="hero-subtitle">{headerState.contextLabel}</p>
                  )}
                </div>
              </div>
              <span
                className={
                  headerState.isLiveBadge
                    ? "live-pill"
                    : "status-pill hero-status-pill"
                }
              >
                {headerState.isLiveBadge && <span className="live-dot" aria-hidden="true" />}
                {headerState.statusLabel}
              </span>
            </div>

            <div className="score-row">
              <p className="score-value">
                {displayScorecard.runs}/{displayScorecard.wickets}
              </p>
              <div className="score-pills">
                <span className="score-meta-pill">
                  <span className="score-meta-pill-label">Overs</span>
                  {displayScorecard.overs}
                </span>
                <span className="score-meta-pill">
                  <span className="score-meta-pill-label">CRR</span>
                  {displayScorecard.runRate.toFixed(2)}
                </span>
                {displayScorecard.target !== null && (
                  <span className="score-meta-pill score-meta-pill-accent">
                    <span className="score-meta-pill-label">Target</span>
                    {displayScorecard.target}
                  </span>
                )}
              </div>
            </div>

            <div className="hero-progress-wrap">
              <div className="hero-progress-meta">
                <span>{progressLabel}</span>
                <span>
                  {progressPct}% · {progressRight}
                </span>
              </div>
              <div
                className="hero-progress-track"
                role="progressbar"
                aria-label={progressLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
              >
                <div
                  className="hero-progress-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </section>
        )}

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
          {activeTab === "ask" && <AskMatchPanel matchId="demo" />}
          {activeTab === "chat" && <FanChatPanel matchId={matchId} />}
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
