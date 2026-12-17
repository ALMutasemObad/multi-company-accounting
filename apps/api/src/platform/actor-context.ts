export type ActorContext = {
  userId: bigint;
  companyId: bigint;
  /** Set for request actors (auth.authorize); used for the session's branch choice (ADR-035). */
  sessionId?: bigint | undefined;
};
