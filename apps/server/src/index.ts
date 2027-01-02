export { statsHeaders } from "./stats-headers.ts"
export { createApp, withUpdate } from "./app.ts"
export { BACKGROUND, connect, connectLocal, idleServer, mayReplaceOlder, restartServer, running, serveCommand, stopServer } from "./client.ts"
export { lastRuns, nextRuns, phoneFor, Scheduler } from "./scheduler.ts"
export { installService, serviceEnv, serviceProgram, uninstallService } from "./service.ts"
export { BusyError, runRecord } from "./runs.ts"
export { NotReadyError, SeveralError } from "./phones.ts"
export { readServerInfo, serve, webAddress, webDoor, type ServerInfo } from "./serve.ts"
export {
  addClient,
  agentOnboardingPrompt,
  claimOnboard,
  findClient,
  fingerprint,
  fingerprintOfHash,
  hashToken,
  readSeen,
  REMOTE_SCOPES,
  DEFAULT_ONBOARD_TTL_MINUTES,
  DEFAULT_SHORTLINK_API,
  generateOnboardLink,
  generateRemoteToken,
  deviceAllowed,
  matchesAllowedPhone,
  normalizeHost,
  normalizeUrl,
  onboardLinkUrl,
  phoneSpec,
  readRemoteConfig,
  remoteEndpoint,
  remoteFile,
  renderRemoteDocs,
  shortenOnboardUrl,
  writeRemoteConfig,
  type RemoteClient,
  type RemoteClientConfig,
  type RemoteScope,
  type RemoteConfig,
  type RemoteHostConfig,
  type RemoteOnboardLink,
} from "./remote.ts"
export {
  defaultExec,
  findTailscaleBin,
  tailscaleServeOff,
  tailscaleServeOn,
  tailscaleStatus,
  type ExecFn,
  type ExecResult,
  type TailscaleServeResult,
  type TailscaleStatus,
} from "./tailscale.ts"
export { compiled } from "./web.ts"
export { deleteFeedback, draftFeedback, phonesSummary, sendFeedback, systemWords, type FeedbackBody } from "./feedback.ts"
export { keyFingerprint, newPairing, parsePairingLink, readRelayConfig, ensureRelayConfig, relayFile, relayUrl, writeRelayConfig, PAIRING_TTL_MINUTES, type PairingInvite, type RelayClient, type RelayHostConfig, type RelayScope } from "./relay.ts"
export { newKeyPair, Sealer, viewerHello, type HelloBack, type KeyPair } from "./relay-crypto.ts"
export { FRAME } from "./relay-host.ts"
