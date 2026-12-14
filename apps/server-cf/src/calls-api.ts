const CALLS_BASE_URL = "https://rtc.live.cloudflare.com/v1";

export interface CallsEnvCredentials {
  CALLS_APP_ID: string;
  CALLS_APP_SECRET: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

export async function cfCreateSession(creds: CallsEnvCredentials): Promise<{ sessionId: string }> {
  if (!creds.CALLS_APP_ID || !creds.CALLS_APP_SECRET) {
    throw new Error("Cloudflare Realtime SFU credentials (CALLS_APP_ID / CALLS_APP_SECRET) are not configured.");
  }

  const res = await fetch(`${CALLS_BASE_URL}/apps/${creds.CALLS_APP_ID}/sessions/new`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.CALLS_APP_SECRET}`,
    },
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Cloudflare SFU session creation failed (${res.status}): ${txt}`);
  }
  return (await res.json()) as { sessionId: string };
}

export async function cfPublishAudioTrack(
  creds: CallsEnvCredentials,
  sessionId: string,
  sdpOffer: string,
  trackName: string
): Promise<{
  sessionDescription: { type: "answer" | "offer"; sdp: string };
  tracks: Array<{ trackName: string; mid?: string }>;
}> {
  const res = await fetch(`${CALLS_BASE_URL}/apps/${creds.CALLS_APP_ID}/sessions/${sessionId}/tracks/new`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.CALLS_APP_SECRET}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sessionDescription: { type: "offer", sdp: sdpOffer },
      tracks: [{ location: "local", trackName }],
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Cloudflare SFU publish failed (${res.status}): ${txt}`);
  }
  return (await res.json()) as {
    sessionDescription: { type: "answer" | "offer"; sdp: string };
    tracks: Array<{ trackName: string; mid?: string }>;
  };
}

export async function cfSubscribeRemoteTracks(
  creds: CallsEnvCredentials,
  subscriberSessionId: string,
  remoteTracks: Array<{ sessionId: string; trackName: string; ownerConnectionId: string }>
): Promise<{
  sessionDescription?: { type: "offer" | "answer"; sdp: string };
  tracks: Array<{ trackName: string; sessionId?: string; mid?: string; ownerConnectionId?: string }>;
}> {
  const res = await fetch(
    `${CALLS_BASE_URL}/apps/${creds.CALLS_APP_ID}/sessions/${subscriberSessionId}/tracks/new`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.CALLS_APP_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tracks: remoteTracks.map((t) => ({
          location: "remote",
          sessionId: t.sessionId,
          trackName: t.trackName,
        })),
      }),
    }
  );

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Cloudflare SFU subscribe failed (${res.status}): ${txt}`);
  }

  const data = (await res.json()) as {
    sessionDescription?: { type: "offer" | "answer"; sdp: string };
    tracks?: Array<{ trackName: string; sessionId?: string; mid?: string }>;
  };

  const enrichedTracks = (data.tracks ?? []).map((t, idx) => ({
    ...t,
    ownerConnectionId: remoteTracks[idx]?.ownerConnectionId,
  }));

  return {
    sessionDescription: data.sessionDescription,
    tracks: enrichedTracks,
  };
}

export async function cfRenegotiateSession(
  creds: CallsEnvCredentials,
  sessionId: string,
  sdpAnswer: string
): Promise<void> {
  const res = await fetch(
    `${CALLS_BASE_URL}/apps/${creds.CALLS_APP_ID}/sessions/${sessionId}/renegotiate`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${creds.CALLS_APP_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sessionDescription: { type: "answer", sdp: sdpAnswer },
      }),
    }
  );

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Cloudflare SFU renegotiate failed (${res.status}): ${txt}`);
  }
}

export async function cfGenerateTurnIceServers(
  creds: CallsEnvCredentials
): Promise<Array<{ urls: string | string[]; username?: string; credential?: string }>> {
  const base: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
    { urls: "stun:stun.cloudflare.com:3478" },
  ];

  if (!creds.TURN_KEY_ID || !creds.TURN_KEY_API_TOKEN) {
    return base;
  }

  try {
    const res = await fetch(
      `${CALLS_BASE_URL}/turn/keys/${creds.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.TURN_KEY_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: 86400 }),
      }
    );
    if (res.ok) {
      const json = (await res.json()) as {
        iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
      };
      if (json.iceServers?.length) return json.iceServers;
    }
  } catch {
    // Fallback to Cloudflare STUN
  }
  return base;
}
