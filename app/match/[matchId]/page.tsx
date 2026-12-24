import Game from "@/components/match/Game";
import MapBan from "@/components/match/MapBan";
import GameStats from "@/components/match/GameStats";
import MatchStats from "@/components/match/MatchStats";
import VetoBoard from "@/components/match/veto/VetoBoard";
import { getMapsCached } from "@/lib/common/cache";
import { TEAM_LOGOS_URL } from "@/lib/common/constants/urls";
import { TIER_COLOR_MAP } from "@/lib/common/constants/tiers";
import { SECONDARY_MAP_LIST_URL } from "@/lib/common/constants/maps";
import { MATCH_TIME_OPTIONS, toTailwindCustomHexCode } from "@/lib/common/format";
import LocalDate from "@/components/common/LocalDate";
import { getMatch, MatchDetail, MatchTeam } from "@/lib/queries/match/match";
import {
  getVetoState,
  getViewerVetoRole,
  MatchVeto,
} from "@/lib/queries/match/getVetoState";
import { getWebMapbansFlags } from "@/lib/queries/control/control";
import { auth } from "@/lib/auth/auth";
import { getUserRoles, hasAccess } from "@/lib/auth/access";
import { Roles } from "@/prisma";
import {
  previewVetoSelection,
  submitMapPick,
  submitSidePick,
} from "./actions";
import VetoStartButton from "@/components/match/veto/VetoStartButton";
import VetoResetButton from "@/components/match/veto/VetoResetButton";
import { CheckBadgeIcon } from "@heroicons/react/24/solid";
import { MapBansSide, MapBanType } from "@prisma/client";
import { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";

const VETO_START_WINDOW_MS = 12 * 60 * 60 * 1000;
const VETO_STAFF_ROLES = [Roles.ADMIN, Roles.LEAD_TECH];

type PlayedMapBans = {
  id: number;
  matchID: number;
  order: number;
  type: MapBanType;
  team: number | null;
  map: string | null;
  side: MapBansSide | null;
  gameId?: string;
};

type Props = {
  params: Promise<{ matchId: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { matchId } = await params;
  const matchInfo = await getMatch(matchId);

  const homeTeam = matchInfo?.Home;
  const awayTeam = matchInfo?.Away;

  let matchDay = "MATCH";
  if (matchInfo?.matchDay) {
    matchDay = `MD ${matchInfo?.matchDay}`;
  }

  return {
    title: `VDC | S${matchInfo?.season} ${matchInfo?.tier} ${matchDay}: ${homeTeam?.Franchise.slug} VS ${awayTeam?.Franchise.slug}`,
    description: `Season ${matchInfo?.season} ${matchInfo?.tier} ${matchInfo?.tier}Match Day ${matchInfo?.matchDay}. ${homeTeam?.Franchise.slug} ${homeTeam?.name} VS ${awayTeam?.Franchise.slug} ${awayTeam?.name}`,
  };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ matchId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { matchId } = await params;
  const [matchInfo, maps] = await Promise.all([
    getMatch(matchId),
    getMapsCached(),
  ]);
  if (!matchInfo) notFound();

  const gameParam = (await searchParams).game;
  const gameOverview = matchInfo?.Games.find(
    (game) => typeof gameParam === "string" && game.gameID === gameParam,
  );
  const mapPick = matchInfo?.MapBans.find(
    (mapBan) => mapBan.map === gameOverview?.map,
  )?.team;

  const gameOverviewWithTeam = gameOverview
    ? { ...gameOverview, mapPick }
    : null;

  const homeTeam = matchInfo?.Home;
  const awayTeam = matchInfo?.Away;

  const vetoView =
    homeTeam && awayTeam
      ? await loadVetoView(matchInfo, homeTeam.id, awayTeam.id)
      : null;

  const teams = {
    home: homeTeam,
    away: awayTeam,
  };
  const homeTeamBrand = homeTeam?.Franchise.Brand;
  const awayTeamBrand = awayTeam?.Franchise.Brand;

  const tierColor = TIER_COLOR_MAP[matchInfo!.tier];
  const homeTeamColor = toTailwindCustomHexCode(homeTeamBrand!.colorPrimary);
  const awayTeamColor = toTailwindCustomHexCode(awayTeamBrand!.colorPrimary);

  const matchGames = matchInfo?.Games;

  let homeWins = 0,
    awayWins = 0;

  matchGames?.forEach((game) => {
    if (game.winner === homeTeam?.id) homeWins++;
    else awayWins++;
  });

  // Every veto row renders; only maps with a submitted game link to its stats,
  // so a picked-but-unplayed map still shows mid-series.
  const mapBansWithGameId: PlayedMapBans[] = [...(matchInfo?.MapBans ?? [])]
    .map((mapBan) => {
      const playedGame = matchGames?.find(
        (game) => game.map?.toUpperCase() === mapBan.map?.toUpperCase(),
      );
      return playedGame ? { ...mapBan, gameId: playedGame.gameID } : mapBan;
    })
    .sort((firstItem, secondItem) => firstItem.order - secondItem.order);
  const today = new Date();
  const matchDateObj = new Date(matchInfo!.dateScheduled);
  const isInFuture = matchDateObj > today;
  const hasSubmittedGames = (matchGames?.length ?? 0) > 0;
  // A veto can still be running (or awaiting results) after the scheduled time,
  // so the pre-match view holds until games are actually submitted.
  const showPreMatchView = isInFuture || !hasSubmittedGames;

  const hasMapBaps = matchInfo?.MapBans.length !== 0;
  return (
    <div className="mx-auto max-w-7xl pb-10 xl:px-8 xl:py-12">
      <div className="mx-auto xl:max-w-7xl">
        <div className="relative xl:col-span-5 xl:rounded-3xl px-3 xl:px-10 py-10 overflow-hidden xl:shadow-2xl">
          <div
            className="absolute inset-0 bg-gradient-to-r from-[var(--h)] to-[var(--a)] brightness-40 dark:brightness-20"
            style={
              {
                "--h": homeTeamColor,
                "--a": awayTeamColor,
              } as React.CSSProperties
            }
          />

          <div className="relative flex flex-col w-full">
            <div className="flex flex-row justify-between">
              <TeamIdentity
                team={homeTeam}
                teamBrand={homeTeamBrand}
                side="HOME"
              />
              <div className="flex flex-col text-2xl text-center">
                <h1 className={`text-${tierColor} text-lg`}>
                  {matchInfo?.tier}
                </h1>
                <div className="flex flex-row gap-5 m-auto text-4xl text-vdcRed">
                  <h1>{homeWins}</h1>
                  <h1>/</h1>
                  <h1>{awayWins}</h1>
                </div>
                <h1 className={`text-lg text-vdcRed`}>
                  {matchInfo?.matchType.replaceAll("_", " ")}
                </h1>
              </div>
              <TeamIdentity
                team={awayTeam}
                teamBrand={awayTeamBrand}
                side="AWAY"
              />
            </div>
          </div>
        </div>
        <div className="flex flex-row flex-wrap justify-between gap-x-4 text-sm xl:text-lg p-2 xl:p-0 xl:py-2">
          <h1>
            SEASON {matchInfo?.season} MATCH DAY {matchInfo.matchDay}
          </h1>
          <h1>
            <LocalDate
              date={matchDateObj}
              options={{
                month: "short",
                day: "2-digit",
                weekday: "short",
                year: "numeric",
                ...MATCH_TIME_OPTIONS,
              }}
            />
          </h1>
        </div>
        {showPreMatchView ? (
          <>
            {vetoView && homeTeam && awayTeam && (
              <div className="p-5 xl:p-0 xl:py-5 text-sm xl:text-lg">
                <VetoBoard
                  veto={vetoView.veto}
                  teams={{ home: homeTeam, away: awayTeam }}
                  maps={maps}
                  viewerTeamId={vetoView.viewerTeamId}
                  viewerActsForAnyTeam={vetoView.viewerActsForAnyTeam}
                  actions={{
                    preview: previewVetoSelection.bind(null, matchInfo.matchID),
                    submitMap: submitMapPick.bind(null, matchInfo.matchID),
                    submitSide: submitSidePick.bind(null, matchInfo.matchID),
                  }}
                  wsPath={`/ws/veto?matchID=${matchInfo.matchID}`}
                  headerControls={
                    <>
                      <a
                        href={`/match/${matchInfo.matchID}/broadcast`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-vdcBlue px-2 py-1 text-xs uppercase tracking-wider text-vdcBlue hover:bg-vdcBlue hover:text-vdcWhite"
                      >
                        <h2>Spectator View</h2>
                      </a>
                      {vetoView.veto.state.phase === "not-started"
                        ? vetoView.canStart && (
                            <VetoStartButton matchID={matchInfo.matchID} />
                          )
                        : vetoView.viewerIsStaff && (
                            <VetoResetButton matchID={matchInfo.matchID} />
                          )}
                    </>
                  }
                />
              </div>
            )}
            <div className="px-5 xl:px-0">
              <h2 className="mt-4 rounded-lg border border-vdcRed/40 bg-vdcRed/10 px-4 py-3 text-sm xl:text-lg text-center">
                This match has not been played yet! Stats and game details will
                be available after the match has been completed and submitted.
              </h2>
            </div>
          </>
        ) : (
          <>
            {gameOverview && (
              <Link href={`/match/${matchId}`}>
                <div className="bg-vdcRed p-1.5 rounded-lg text-xs xl:text-lg text-center text-vdcWhite hover:cursor-pointer hover:brightness-95">
                  <h1>MATCH OVERVIEW</h1>
                </div>
              </Link>
            )}
            {hasMapBaps ? (
              <div className="p-5 xl:p-0 xl:py-5 text-sm xl:text-lg">
                <h1>MAP BANS / PICKS</h1>
                <div className="flex flex-col xl:flex-row gap-1 mx-auto">
                  {mapBansWithGameId.map((mapBan, i) => (
                    <MapBan
                      key={mapBan.id}
                      mapBan={mapBan}
                      teams={teams}
                      maps={maps}
                      delay={i * 75}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-5 xl:p-0 xl:py-5 text-sm xl:text-lg">
                <h1>Games Played</h1>
                <div className="flex flex-col gap-1 mx-auto">
                  {matchInfo.Games.map((game, i) => (
                    <Game
                      key={game.gameID}
                      game={game}
                      gameNumber={i}
                      maps={maps}
                      delay={i * 75}
                    />
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-4 p-5 xl:p-0 xl:py-5 text-sm xl:text-lg">
              {gameOverviewWithTeam && (
                <MatchOverview
                  gameOverview={gameOverviewWithTeam}
                  teams={teams}
                />
              )}
              <h1>Match Stats</h1>
              {gameOverview ? (
                <GameStats gameId={gameOverview.gameID} />
              ) : (
                <MatchStats matchId={matchId} />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

type MatchTeams = {
  home: MatchTeam | null | undefined;
  away: MatchTeam | null | undefined;
};

type VetoView = {
  veto: MatchVeto;
  viewerTeamId: number | null;
  viewerIsStaff: boolean;
  viewerActsForAnyTeam: boolean;
  canStart: boolean;
};

async function loadVetoView(
  matchInfo: MatchDetail,
  homeTeamId: number,
  awayTeamId: number,
): Promise<VetoView | null> {
  const [session, veto, mapbansFlags] = await Promise.all([
    auth(),
    getVetoState(matchInfo.matchID, matchInfo.matchType),
    getWebMapbansFlags(),
  ]);

  if (!mapbansFlags.enabled) return null;
  if (!veto) return null;

  const userId = session?.user?.id ?? null;
  const [viewerRole, viewerRoles] = await Promise.all([
    getViewerVetoRole(userId, homeTeamId, awayTeamId),
    userId ? getUserRoles(userId) : Promise.resolve(""),
  ]);
  const viewerIsStaff = hasAccess(viewerRoles, VETO_STAFF_ROLES);
  if (mapbansFlags.staffOnly && !viewerIsStaff) {
    const vetoExists = veto.state.phase !== "not-started";
    if (!vetoExists) return null;
    return {
      veto,
      viewerTeamId: null,
      viewerIsStaff: false,
      viewerActsForAnyTeam: false,
      canStart: false,
    };
  }

  const viewerActsForAnyTeam = mapbansFlags.staffOnly && viewerIsStaff;
  const msUntilMatch = new Date(matchInfo.dateScheduled).getTime() - Date.now();
  const canStart =
    (viewerRole.teamId !== null || viewerActsForAnyTeam) &&
    veto.state.phase === "not-started" &&
    msUntilMatch <= VETO_START_WINDOW_MS &&
    msUntilMatch > 0;

  return {
    veto,
    viewerTeamId: viewerRole.teamId,
    viewerIsStaff,
    viewerActsForAnyTeam,
    canStart,
  };
}

type GameOverviewWithPick = MatchDetail["Games"][number] & {
  mapPick: number | null | undefined;
};

async function MatchOverview({
  gameOverview,
  teams,
}: {
  gameOverview: GameOverviewWithPick;
  teams: MatchTeams;
}) {
  const maps = await getMapsCached();
  const map = gameOverview.map;
  const bgImage = map
    ? SECONDARY_MAP_LIST_URL(maps[map.toUpperCase()])
    : "/map-placeholder.webp";
  return (
    <>
      <h1>Game Overview</h1>
      <div className="flex flex-col gap-2 relative p-10 rounded-lg">
        <Image
          alt={gameOverview.gameID}
          src={bgImage}
          width={1920}
          height={1080}
          sizes="(min-width: 1280px) 1216px, 100vw"
          className={`absolute inset-0 -z-10 size-full object-cover rounded-lg ${
            map
              ? "brightness-175 dark:brightness-90"
              : "brightness-50 dark:brightness-30 object-[70%_30%]"
          }`}
        />

        <div className="flex flex-col justify-between gap-2 text-vdcWhite">
          <div className="flex flex-col text-xs xl:text-sm">
            <h2>Game type: {gameOverview.gameType}</h2>
            <h2>Rounds played: {gameOverview.rounds}</h2>
          </div>

          <div className="flex flex-row justify-between">
            <OverviewScore
              team={teams.home}
              score={gameOverview.roundsWonHome}
              isHome={true}
              pick={gameOverview.mapPick}
              winner={gameOverview.winner}
            />
            <OverviewScore
              team={teams.away}
              score={gameOverview.roundsWonAway}
              isHome={false}
              pick={gameOverview.mapPick}
              winner={gameOverview.winner}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function OverviewScore({
  team,
  score,
  isHome,
  pick,
  winner,
}: {
  team: MatchTeam | null | undefined;
  score: number;
  isHome: boolean;
  pick: number | null | undefined;
  winner: number | null;
}) {
  const mapPick = pick === team?.id;
  const isWinner = team?.id === winner;
  return (
    <div
      className={`flex flex-row gap-2 xl:gap-5 ${
        !isHome && "flex-row-reverse"
      }`}
    >
      <Image
        alt={String(team?.id)}
        src={`${TEAM_LOGOS_URL}${team?.Franchise.Brand?.logo}`}
        width={60}
        height={60}
        className="size-10 xl:size-15 m-auto"
      />
      <h1
        className={`text-xl m-auto xl:text-3xl ${
          isWinner ? "text-vdcGreen" : "text-vdcRed"
        }`}
      >
        {score}
      </h1>
      {mapPick && (
        <div
          className={`flex flex-row m-auto gap-2 ${
            !isHome && "flex-row-reverse"
          }`}
        >
          <CheckBadgeIcon className="size-5 m-auto text-vdcBlue" />
          <h1 className="hidden xl:block">MAP PICK</h1>
        </div>
      )}
    </div>
  );
}

function TeamIdentity({
  team,
  teamBrand,
  side,
}: {
  team: MatchTeam | null | undefined;
  teamBrand: MatchTeam["Franchise"]["Brand"] | undefined;
  side: "HOME" | "AWAY";
}) {
  const franchiseSlug = team?.Franchise.slug;
  const teamTierSlug = team?.tier.toLowerCase();

  return (
    <div className="flex flex-col text-center w-1/3 hover:brightness-80">
      <h1 className="text-vdcWhite ">{team?.Franchise.slug}</h1>
      <Link href={`/franchises/${franchiseSlug}?team=${teamTierSlug}`}>
        <Image
          alt={`${teamBrand?.logo}`}
          src={`${TEAM_LOGOS_URL}${teamBrand?.logo}`}
          width={200}
          height={200}
          className="size-25 xl:size-50 drop-shadow-lg m-auto"
        />
      </Link>
      <h1 className="text-vdcWhite truncate">{team?.name}</h1>
      <h2 className="text-[10px] tracking-wider uppercase text-vdcRed">
        {side}
      </h2>
    </div>
  );
}
