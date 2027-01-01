/* =========================================================
   SIMPOCHAT — FULL APP.JS REPLACEMENT
   Section 1/5
   ========================================================= */

"use strict";

/* ---------------------------------------------------------
   STORAGE + APP CONSTANTS
   --------------------------------------------------------- */

const STORAGE_KEY = "simpochat-state-v3";
const LEGACY_STORAGE_KEY = "simpochat-state-v2";
const THEME_KEY = "simpochat-theme";
const PROFILE_SETUP_KEY = "simpochat-profile-setup-v1";
const SESSION_TOKEN_KEY = "simpochat-session-token-v1";
const SIMPOCHAT_ACCESS_URL =
  "https://uaxxzgkvjzemsevuzlcw.supabase.co/functions/v1/check-simpochat-access";
/* SIMPOCHAT ADMIN AUTHENTICATION */

const SIMPOCHAT_SUPABASE_URL =
  "https://uaxxzgkvjzemsevuzlcw.supabase.co";

const SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_eFDiUyA-VKl-evisRW_bHQ_bE29hJM1";

const SIMPOCHAT_ADMIN_EMAIL =
  "godstimewealth898@gmail.com";

const simpoAdminAuth =
  window.supabase?.createClient(
    SIMPOCHAT_SUPABASE_URL,
    SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY,
    {
      auth: {
        flowType: "pkce",
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "simpochat-admin-auth-v1"
      }
    }
  );

const MESSAGE_LIFETIME = 2 * 24 * 60 * 60 * 1000;
const TWO_DAYS_MS = MESSAGE_LIFETIME;

const CATEGORIES = [
  "Business",
  "Technology",
  "Creative",
  "Education",
  "Community",
  "Entertainment",
  "Investment",
  "Sports",
  "Opportunities",
  "Other"
];

/* ---------------------------------------------------------
   BASIC HELPERS
   --------------------------------------------------------- */

const $ = (selector) => document.querySelector(selector);

const screen = $("#screen");
const modalRoot = $("#modal-root");

let longPressTimer = null;
let longPressTriggered = false;

// Prevent older group-opening requests from taking over navigation.
let openGroupRequestVersion = 0;

let messageActionTimer = null;
let activeMessageActionId = null;
let pendingReplyMessageId = null;

// Keep photo files available for retry while the app is open.
const pendingPhotoUploads = new Map();
const pendingDocumentUploads = new Map();

/* =========================================================
   SIMPOCHAT — BACKGROUND POST QUEUE STORAGE
   ========================================================= */

const SIMPO_POST_QUEUE_DB =
  "simpochat-background-posts";

const SIMPO_POST_QUEUE_STORE =
  "pending-posts";


function simpoOpenPostQueueDB() {

  return new Promise((resolve, reject) => {

    const request = indexedDB.open(
      SIMPO_POST_QUEUE_DB,
      1
    );

    request.onupgradeneeded = () => {

      const db = request.result;

      if (
        !db.objectStoreNames.contains(
          SIMPO_POST_QUEUE_STORE
        )
      ) {

        db.createObjectStore(
          SIMPO_POST_QUEUE_STORE,
          {
            keyPath: "id"
          }
        );

      }

    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error);
    };

  });

}


async function simpoSaveQueuedPost(post) {

  const db = await simpoOpenPostQueueDB();

  return new Promise((resolve, reject) => {

    const transaction = db.transaction(
      SIMPO_POST_QUEUE_STORE,
      "readwrite"
    );

    transaction
      .objectStore(SIMPO_POST_QUEUE_STORE)
      .put(post);

    transaction.oncomplete = () => {
      db.close();
      resolve(true);
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(
        transaction.error ||
        new Error("Post queue storage failed.")
      );
    };

  });

}


async function simpoGetQueuedPosts() {

  const db = await simpoOpenPostQueueDB();

  return new Promise((resolve, reject) => {

    const transaction = db.transaction(
      SIMPO_POST_QUEUE_STORE,
      "readonly"
    );

    const request = transaction
      .objectStore(SIMPO_POST_QUEUE_STORE)
      .getAll();

    let posts = [];

    request.onsuccess = () => {
      posts = request.result || [];
    };

    transaction.oncomplete = () => {
      db.close();
      resolve(posts);
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

  });

}


async function simpoDeleteQueuedPost(postId) {

  const db = await simpoOpenPostQueueDB();

  return new Promise((resolve, reject) => {

    const transaction = db.transaction(
      SIMPO_POST_QUEUE_STORE,
      "readwrite"
    );

    transaction
      .objectStore(SIMPO_POST_QUEUE_STORE)
      .delete(postId);

    transaction.oncomplete = () => {
      db.close();
      resolve(true);
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

  });

}


// SIMPOCHAT — PENDING POST QUEUE

let pendingPostUploads = [];

let pendingPostQueueReady = false;

let pendingPostWorkerActive = false;

let pendingPostWorkerQueue = Promise.resolve();


async function simpoLoadPendingPostQueue() {

  try {

    const savedPosts =
      await simpoGetQueuedPosts();

    pendingPostUploads =
      savedPosts.map(post => {

        // An upload that was running when the app
        // closed must be treated as interrupted.

        if (post.status === "uploading") {
          post.status = "failed";
          post.error = "Upload interrupted. Tap retry to try again.";
        }

        // Recreate preview URLs from the saved files.
        // Object URLs themselves cannot be stored in IndexedDB.

        post.previewUrl = "";

        const firstFile =
          post.files?.[0]?.file;

        if (firstFile) {
          post.previewUrl =
            URL.createObjectURL(firstFile);
        }

        return post;

      });

    // Save interrupted statuses.

    for (const post of pendingPostUploads) {

      if (post.status === "failed") {
        await simpoSaveQueuedPost(post);
      }

    }

    pendingPostQueueReady = true;
    if (navigator.onLine) {
      void simpoRetryFailedPendingPosts();
    }

    if (state.screen === "posts") {
      renderPosts();
    }

    return pendingPostUploads;

  } catch (error) {

    console.error(
      "SimpoChat pending post queue could not load:",
      error
    );

    pendingPostQueueReady = true;

    return [];

  }

}

async function simpoRetryFailedPendingPosts() {

  if (
    !pendingPostQueueReady ||
    !navigator.onLine
  ) {
    return;
  }

  const failedPostIds =
    pendingPostUploads
      .filter(post => post.status === "failed")
      .map(post => post.id);

  for (const postId of failedPostIds) {

    if (!navigator.onLine) {
      break;
    }

    await simpoProcessPendingPost(postId);

  }

}

window.addEventListener("online", () => {

  void simpoRetryFailedPendingPosts();

  void simpoRetryFailedTemporaryChatTexts();

});


function simpoFindPendingPost(postId) {

  return pendingPostUploads.find(
    post => post.id === postId
  ) || null;

}


function simpoReleasePendingPostPreview(post) {

  if (post?.previewUrl) {

    URL.revokeObjectURL(
      post.previewUrl
    );

    post.previewUrl = "";

  }

}


// SIMPOCHAT — LIVEKIT CALL STATE
let activeLiveKitRoom = null;
let activeCallContext = null;
let isLeavingLiveKitCall = false;

function uid(prefix = "id") {
  return `${prefix}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function now() {
  return Date.now();
}

function randomHue() {
  return Math.floor(Math.random() * 360);
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  }[char]));
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleDateString([], {
    day: "numeric",
    month: "short"
  });
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

/* ---------------------------------------------------------
   SIMPOCHAT — CALL SERVICE REQUEST
   --------------------------------------------------------- */

async function callServiceRequest(payload) {
  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (!sessionToken) {
    throw new Error(
      "Your session has expired. Please reopen SimpoChat."
    );
  }

  const response = await fetch(
    "https://uaxxzgkvjzemsevuzlcw.supabase.co/functions/v1/simpochat-calls",
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${sessionToken}`
      },

      body: JSON.stringify(payload)
    }
  );

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      "The calling server returned an invalid response."
    );
  }

  if (!response.ok || !data.allowed) {
    throw new Error(
      data.message || "The call request failed."
    );
  }

  return data;
}


/* =========================================================
   SIMPOCHAT — UNREAD MESSAGE COUNTS
   ========================================================= */

let simpoUnreadRefreshPromise = null;
let simpoUnreadLastRefresh = 0;

async function markGroupAsRead(groupId) {
  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (!sessionToken || !groupId) return false;

  try {
    const response = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${sessionToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "mark_group_read",
        group_id: groupId
      })
    });

    const data = await response.json();

    if (!response.ok || !data.allowed) {
      throw new Error(data.message || "Unable to update read status.");
    }

    const group = getGroup(groupId);

    if (group) {
      group.unseen = 0;
      group.unseenCount = 0;
    }

    state.unseen = state.unseen || {};
    state.unseen[groupId] = 0;

    saveState();
    return true;

  } catch (error) {
    console.error("SimpoChat markGroupAsRead:", error);
    return false;
  }
}


async function refreshUnreadCounts(force = false) {
  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (!sessionToken) return;
   
  // Remember the account that started this request.
  const requestUserId =
    state.currentUser?.id || null;
   
  if (simpoUnreadRefreshPromise) {
    return simpoUnreadRefreshPromise;
  }

  if (
    !force &&
    Date.now() - simpoUnreadLastRefresh < 15000
  ) {
    return;
  }

  simpoUnreadLastRefresh = Date.now();

  simpoUnreadRefreshPromise = (async () => {
    try {
      const response = await fetch(SIMPOCHAT_ACCESS_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${sessionToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          action: "get_unread_counts"
        })
      });

      const data = await response.json();
      
      // Ignore responses from an outdated session.
      const currentSessionToken =
        localStorage.getItem(
          SESSION_TOKEN_KEY
        );

      if (
        currentSessionToken !== sessionToken ||
        (
          requestUserId &&
          String(state.currentUser?.id) !==
            String(requestUserId)
        )
      ) {
        return;
      }
       
      if (!response.ok || !data.allowed) {
        throw new Error(data.message || "Unable to load unread counts.");
      }

      const counts = Array.isArray(data.unread_counts)
        ? data.unread_counts
        : [];

      state.unseen = state.unseen || {};

      let changed = false;

      counts.forEach(item => {
        const group = getGroup(item.group_id);
        const count = Math.max(
          0,
          Number(item.unread_count || 0)
        );

        state.unseen[item.group_id] = count;

        if (group) {
          if (Number(group.unseen || 0) !== count) {
            changed = true;
          }

          group.unseen = count;
          group.unseenCount = count;
        }
      });

      saveState();

      if (
        changed &&
        ["home", "starred", "archived"].includes(state.screen)
      ) {
        render();
      }

    } catch (error) {
      console.error("SimpoChat refreshUnreadCounts:", error);
    } finally {
      simpoUnreadRefreshPromise = null;
    }
  })();

  return simpoUnreadRefreshPromise;
}


/* ---------------------------------------------------------
   SIMPOCHAT — LIVEKIT CALL SCREEN
   --------------------------------------------------------- */

function updateCallParticipantStatus() {
  if (!activeCallContext) return;

  const status = document.getElementById("simpo-call-status");
  if (!status) return;

  const room = activeLiveKitRoom;
  const joinedCount = room
    ? room.remoteParticipants.size + 1
    : 1;

  if (activeCallContext.isHost) {
    status.textContent = joinedCount === 1
      ? "Waiting for members to join…"
      : `${joinedCount} members joined · Waiting for others…`;
  } else {
    status.textContent = `${joinedCount} members in the call`;
  }
}

function renderLiveKitCallScreen() {
  if (!activeCallContext) return;

  const { group, type } = activeCallContext;

  document.body.classList.add("simpo-call-active");

  screen.innerHTML = `
    <section class="simpo-live-call">

      <header class="simpo-live-call-header">
        <div>
          <strong>${esc(group.name || "Group call")}</strong>
          <small id="simpo-call-status">
            ${activeCallContext.isHost
              ? "Waiting for members to join…"
              : "Connecting to call…"}
          </small>
        </div>
      </header>

      <div
        class="simpo-live-call-participants"
        id="simpo-call-participants"
      >
        <div class="simpo-call-waiting">
          ${activeCallContext.isHost
            ? "Your call is ready. Members can join now."
            : "Connecting to call…"}
        </div>
      </div>

      <div class="simpo-live-call-controls" style="display:flex;justify-content:center;align-items:center;gap:12px;">
      
      <button type="button" data-call-control="mute"
      aria-label="Mute microphone" title="Mute microphone"
      style="width:82px;height:76px;border:1px solid var(--border);border-radius:18px;background:var(--surface);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
      <svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
      <rect x="9" y="2" width="6" height="12" rx="3"/>
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8"/>
      </svg>
      <small style="font-size:10px;">Mute</small>
      </button>
      
      <button type="button" data-call-control="camera"
      ${type !== "video" ? "disabled" : ""}
      aria-label="Camera" title="Camera"
      style="width:82px;height:76px;border:1px solid var(--border);border-radius:18px;background:var(--surface);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
      <svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
      <rect x="2" y="6" width="14" height="12" rx="2"/>
      <path d="m16 10 6-4v12l-6-4z"/>
      </svg>
      <small style="font-size:10px;">Camera</small>
      </button>
      
      <button type="button" class="simpo-call-hangup"
      data-call-control="hangup"
      aria-label="${activeCallContext.isHost ? "End call for everyone" : "Leave call"}"
      title="${activeCallContext.isHost ? "End call for everyone" : "Leave call"}"
      style="width:92px;height:76px;border:0;border-radius:18px;background:#d93636;color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
      <svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 15.5c4.8-4.1 11.2-4.1 16 0l-2.2 3.1a1.5 1.5 0 0 1-2 .4l-2-1.2a1.5 1.5 0 0 1-.7-1.2v-1.1a12 12 0 0 0-4.2 0v1.1a1.5 1.5 0 0 1-.7 1.2l-2 1.2a1.5 1.5 0 0 1-2-.4L4 15.5Z"/>
      </svg>
      <small style="font-size:10px;">${activeCallContext.isHost ? "End for all" : "Leave"}</small>
      </button>
      
      </div>


    </section>
  `;

  updateCallParticipantStatus();
}


/* ---------------------------------------------------------
   SIMPOCHAT — LIVEKIT TRACK DISPLAY
   --------------------------------------------------------- */

function attachLiveKitTrack(track, participant) {
  const container = document.querySelector(
    "#simpo-call-participants"
  );

  if (!container || !track) return;

  const participantId = String(participant.identity)
    .replace(/[^a-zA-Z0-9_-]/g, "");

  let tile = document.getElementById(
    `simpo-call-user-${participantId}`
  );

  if (!tile) {
    tile = document.createElement("div");
    tile.className = "simpo-call-tile";
    tile.id = `simpo-call-user-${participantId}`;

    const name = document.createElement("span");
    name.className = "simpo-call-user-name";
    name.textContent =
      participant.name || participant.identity;

    tile.appendChild(name);
    container.appendChild(tile);
  }

  const mediaElement = track.attach();

  mediaElement.classList.add("simpo-call-media");
  tile.appendChild(mediaElement);
}


/* ---------------------------------------------------------
   SIMPOCHAT — CONNECT TO LIVEKIT
   --------------------------------------------------------- */

async function connectLiveKitCall(joinData) {
  if (!window.LivekitClient) {
    throw new Error(
      "LiveKit did not load. Please refresh SimpoChat and try again."
    );
  }

  if (!joinData || !joinData.livekit) {
    throw new Error(
      "The calling server did not return LiveKit connection details."
    );
  }

  const room = new window.LivekitClient.Room({
    adaptiveStream: true,
    dynacast: true
  });

  activeLiveKitRoom = room;

  room.on("trackSubscribed", (track, publication, participant) => {
    attachLiveKitTrack(track, participant);
  });

  room.on("trackUnsubscribed", (track) => {
    track.detach().forEach(element => element.remove());
  });

  room.on("participantConnected", participant => {
    updateCallParticipantStatus();
    console.log("Member joined the call:", participant.identity);
  });

  room.on("participantDisconnected", participant => {
    const participantId = String(participant.identity)
      .replace(/[^a-zA-Z0-9_-]/g, "");

    document.getElementById(
      `simpo-call-user-${participantId}`
    )?.remove();

    updateCallParticipantStatus();
  });

  room.on("disconnected", () => {
    if (!isLeavingLiveKitCall) {
      console.log("LiveKit connection ended.");
    }
  });

  await room.connect(
    joinData.livekit.url,
    joinData.livekit.token
  );
   
  updateCallParticipantStatus();
   
  await room.localParticipant.setMicrophoneEnabled(true);

  if (activeCallContext.type === "video") {
    await room.localParticipant.setCameraEnabled(true);
  }

  const container = document.querySelector(
    "#simpo-call-participants"
  );

  if (container) {
    container.innerHTML = "";

    room.remoteParticipants.forEach(participant => {
      participant.trackPublications.forEach(publication => {
        if (publication.track) {
          attachLiveKitTrack(
            publication.track,
            participant
          );
        }
      });
    });

    room.localParticipant.videoTrackPublications.forEach(
      publication => {
        if (publication.track) {
          attachLiveKitTrack(
            publication.track,
            room.localParticipant
          );
        }
      }
    );
  }

  return room;
}

/* ---------------------------------------------------------
   SIMPOCHAT — OFFLINE VOICE MESSAGE STORAGE
   Keep audio files on this device until they can be sent.
   --------------------------------------------------------- */

const SIMPO_AUDIO_DB_NAME = "simpochat-offline-audio";
const SIMPO_AUDIO_STORE_NAME = "voice-messages";

function simpoOpenAudioDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SIMPO_AUDIO_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(SIMPO_AUDIO_STORE_NAME)) {
        db.createObjectStore(SIMPO_AUDIO_STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function simpoSaveOfflineAudio(messageId, audioBlob) {
  const db = await simpoOpenAudioDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      SIMPO_AUDIO_STORE_NAME,
      "readwrite"
    );

    transaction.objectStore(SIMPO_AUDIO_STORE_NAME).put(
      audioBlob,
      messageId
    );

    transaction.oncomplete = () => {
      db.close();
      resolve(true);
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error("Audio storage was interrupted."));
    };
  });
}

async function simpoGetOfflineAudio(messageId) {
  const db = await simpoOpenAudioDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      SIMPO_AUDIO_STORE_NAME,
      "readonly"
    );

    const request = transaction
      .objectStore(SIMPO_AUDIO_STORE_NAME)
      .get(messageId);

    request.onsuccess = () => resolve(request.result || null);

    request.onerror = () => reject(request.error);

    transaction.oncomplete = () => db.close();
    transaction.onerror = () => db.close();
  });
}

async function simpoDeleteOfflineAudio(messageId) {
  const db = await simpoOpenAudioDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      SIMPO_AUDIO_STORE_NAME,
      "readwrite"
    );

    transaction.objectStore(SIMPO_AUDIO_STORE_NAME).delete(messageId);

    transaction.oncomplete = () => {
      db.close();
      resolve(true);
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

/* ---------------------------------------------------------
   DEFAULT GROUPS
   --------------------------------------------------------- */

function defaultGroups() {
  return [];
}

/* ---------------------------------------------------------
   DEFAULT APPLICATION STATE
   --------------------------------------------------------- */

function createDefaultState() {
  return {
    screen: "home",
    previousScreen: "home",

    theme:
      localStorage.getItem(THEME_KEY) || "system",

    selectedGroup: null,
    selectedMember: null,
    selectedTemporaryChatId: null,
    temporaryChats: [],
    temporaryInvites: [],


    selectionMode: false,
    selectedItems: [],

    currentUser: {
      id: "me",
      name: "You",
      username: "simpochatter",
      email: "user@example.com",
      avatar: "Y",
      hue: 265
    },

    groups: [],

    starred: [],
    archived: [],

    messages: {},
    posts: [],

    joinRequests: {},

    postFilter: "all",
    searchQuery: ""
  };
}


/* ---------------------------------------------------------
   LOAD SAVED STATE
   --------------------------------------------------------- */

function loadState() {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ||
      localStorage.getItem(LEGACY_STORAGE_KEY);

    if (!raw) {
      return createDefaultState();
    }

    const parsed = JSON.parse(raw);
    const defaults = createDefaultState();

    const demoGroupIds = new Set([
      "creators",
      "business",
      "tech",
      "design",
      "opportunity"
    ]);

    const demoPostIds = new Set([
      "post-1",
      "post-2",
      "post-3",
      "post-4",
      "post-5"
    ]);

    const merged = {
      ...defaults,
      ...parsed
    };

    merged.groups = safeArray(parsed.groups)
      .filter(group =>
        group &&
        !demoGroupIds.has(group.id)
      );

    merged.starred = safeArray(parsed.starred)
      .filter(id => !demoGroupIds.has(id));

    merged.archived = safeArray(parsed.archived)
      .filter(id => !demoGroupIds.has(id));

    merged.selectedItems = safeArray(
      parsed.selectedItems
    );

    const savedMessages =
      parsed.messages &&
      typeof parsed.messages === "object"
        ? parsed.messages
        : {};

    merged.messages = Object.fromEntries(
      Object.entries(savedMessages)
        .filter(([groupId]) =>
          !demoGroupIds.has(groupId)
        )
    );

    merged.posts = safeArray(parsed.posts)
      .filter(post =>
        post &&
        !demoPostIds.has(post.id) &&
        !demoGroupIds.has(post.groupId)
      );

    const savedRequests =
      parsed.joinRequests &&
      typeof parsed.joinRequests === "object"
        ? parsed.joinRequests
        : {};

    merged.joinRequests = Object.fromEntries(
      Object.entries(savedRequests)
        .filter(([groupId]) =>
          !demoGroupIds.has(groupId)
        )
    );

    merged.currentUser = {
      ...defaults.currentUser,
      ...(parsed.currentUser || {})
    };

    return merged;

  } catch (error) {
    console.warn(
      "SimpoChat state reset:",
      error
    );

    return createDefaultState();
  }
}


/* ---------------------------------------------------------
   GLOBAL STATE
   --------------------------------------------------------- */

let state = loadState();

let pendingNewGroupPhoto = "";

let activeCameraStream = null;

let cameraMediaItems = [];

/* ---------------------------------------------------------
   SAVE STATE
   --------------------------------------------------------- */

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(state)
    );

    localStorage.setItem(
      THEME_KEY,
      state.theme
    );

  } catch (error) {
    console.warn(
      "Could not save SimpoChat state:",
      error
    );
  }
}

/* ---------------------------------------------------------
   THEME
   --------------------------------------------------------- */

function applyTheme() {
  document.documentElement.dataset.theme =
    state.theme || "system";
}

/* ---------------------------------------------------------
   GROUP HELPERS
   --------------------------------------------------------- */

function getGroup(id) {
  return state.groups.find(
    group => group.id === id
  );
}

function getMember(group, id) {
  return group?.members?.find(
    member => member.id === id
  );
}

/* ---------------------------------------------------------
   GROUP JOIN NOTIFICATIONS + ADMIN HELPERS
   --------------------------------------------------------- */

function isGroupAdmin(group) {

  if (!group) {
    return false;
  }

  /* Local admin flag */
  if (group.admin === true) {
    return true;
  }

  /* Creator */
  if (
    group.creatorId &&
    state.currentUser?.id &&
    group.creatorId ===
      state.currentUser.id
  ) {
    return true;
  }

  /* Remote/member role */
  const currentMember =
    safeArray(group.members).find(
      member =>
        member.id ===
        state.currentUser?.id
    );

  return (
    currentMember?.role === "admin" ||
    currentMember?.role === "creator"
  );
}


/* ---------------------------------------------------------
   LOAD GROUP JOIN REQUESTS
   --------------------------------------------------------- */

async function loadGroupJoinNotifications(
  groupId
) {

  if (!groupId) {
    return [];
  }

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );
   
  // Remember the account that started this request.
  const requestUserId =
    state.currentUser?.id || null;
   
  if (!sessionToken) {
    return [];
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action:
              "get_group_join_requests",

            group_id:
              groupId
          })
        }
      );

    const data =
      await response.json();
     
    // Reject notification responses from an old session.
    const currentSessionToken =
      localStorage.getItem(
        SESSION_TOKEN_KEY
      );

    if (
      currentSessionToken !== sessionToken ||
      (
        requestUserId &&
        String(state.currentUser?.id) !==
          String(requestUserId)
      )
    ) {
      return [];
    }
     
    if (
      !response.ok ||
      data.allowed !== true
    ) {
      console.warn(
        "Could not load group join requests:",
        data.message
      );

      return [];
    }

    const requests =
      safeArray(data.requests);

    state.groupJoinNotifications =
      state.groupJoinNotifications ||
      {};

    state.groupJoinNotifications[
      groupId
    ] = requests;

    saveState();

    return requests;

  } catch (error) {

    console.error(
      "Group join notifications failed:",
      error
    );

    return [];
  }
}

/* ---------------------------------------------------------
   GET CACHED GROUP JOIN REQUESTS
   --------------------------------------------------------- */

function getGroupJoinNotifications(
  groupId
) {

  return safeArray(
    state.groupJoinNotifications?.[
      groupId
    ]
  );
}


/* ---------------------------------------------------------
   GROUP JOIN NOTIFICATION REFRESH
   --------------------------------------------------------- */

let groupJoinNotificationRefreshTimer = null;

let groupJoinNotificationRefreshGroupId = null;


function updateGroupNotificationDot(groupId) {

  const button =
    document.querySelector(
      '[data-action="group-notifications"]'
    );

  if (!button) {
    return;
  }


  const hasNotifications =
    getGroupJoinNotifications(
      groupId
    ).length > 0;


  const existingDot =
    button.querySelector(
      ".profile-notification-dot"
    );


  if (
    hasNotifications &&
    !existingDot
  ) {

    const dot =
      document.createElement(
        "span"
      );

    dot.className =
      "profile-notification-dot";

    button.appendChild(dot);

  }


  if (
    !hasNotifications &&
    existingDot
  ) {

    existingDot.remove();

  }

}


function startGroupJoinNotificationRefresh(
  groupId
) {

  if (
    groupJoinNotificationRefreshTimer &&
    groupJoinNotificationRefreshGroupId ===
      groupId
  ) {
    return;
  }


  stopGroupJoinNotificationRefresh();


  groupJoinNotificationRefreshGroupId =
    groupId;


  groupJoinNotificationRefreshTimer =
    setInterval(
      async () => {

        if (
          state.screen !==
            "group-profile" ||
          state.selectedGroup !==
            groupId
        ) {

          stopGroupJoinNotificationRefresh();

          return;
        }


        await loadGroupJoinNotifications(
          groupId
        );


        updateGroupNotificationDot(
          groupId
        );

      },
      2000
    );

}


function stopGroupJoinNotificationRefresh() {

  if (
    groupJoinNotificationRefreshTimer
  ) {

    clearInterval(
      groupJoinNotificationRefreshTimer
    );

  }


  groupJoinNotificationRefreshTimer =
    null;

  groupJoinNotificationRefreshGroupId =
    null;

}


/* ---------------------------------------------------------
   SYNC CURRENT USER PROFILE
   --------------------------------------------------------- */

async function syncCurrentUserProfile() {

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );
   
  // Remember which account started this request.
  const requestUserId =
    state.currentUser?.id || null;
   
  if (!sessionToken) {
    return;
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action: "access"
          })
        }
      );


    const data =
      await response.json();
     
    // Reject responses belonging to an old session.
    const currentSessionToken =
      localStorage.getItem(
        SESSION_TOKEN_KEY
      );

    if (
      currentSessionToken !== sessionToken ||
      (
        requestUserId &&
        String(state.currentUser?.id) !==
          String(requestUserId)
      )
    ) {
      return;
    }

    if (
      !response.ok ||
      data.allowed !== true ||
      !data.user
    ) {
      return;
    }


    const serverUser =
      data.user;


    const oldAvatar =
      state.currentUser?.avatarImage ||
      "";


    state.currentUser =
      state.currentUser ||
      {};


    state.currentUser.id =
      serverUser.id;


    state.currentUser.name =
      serverUser.name ||
      state.currentUser.name;


    state.currentUser.email =
      serverUser.email ||
      state.currentUser.email;

    state.currentUser.locationName =
      serverUser.location_name || "";

    state.currentUser.timezone =
      serverUser.timezone || "";

    state.currentUser.locationUpdatedAt =
      serverUser.location_updated_at || "";

    state.currentUser.avatarImage =
      serverUser.avatar_url ||
      "";


    state.currentUser.avatar =
      state.currentUser.name
        ?.charAt(0)
        ?.toUpperCase() ||
      "?";


    if (
      oldAvatar !==
      state.currentUser.avatarImage
    ) {

      saveState();

      render();

    }

  } catch (error) {

    console.error(
      "SimpoChat profile sync failed:",
      error
    );

  }

}

let profileSyncTimer =
  null;


function startProfileSync() {

  if (profileSyncTimer) {
    return;
  }


  syncCurrentUserProfile();


  profileSyncTimer =
    setInterval(
      () => {
        syncCurrentUserProfile();
      },
      10000
    );

}

/* ---------------------------------------------------------
   GLOBAL ADMIN JOIN REQUEST CHECK
   --------------------------------------------------------- */

let globalJoinRequestRefreshTimer = null;

async function checkAdminJoinRequests() {

  if (
    !state.currentUser?.id ||
    !safeArray(state.groups).length
  ) {
    return;
  }

  const adminGroups =
    safeArray(state.groups).filter(
      group =>
        isGroupAdmin(group)
    );

  if (!adminGroups.length) {
    return;
  }

  let hasPendingRequests = false;

  for (const group of adminGroups) {

    const requests =
      await loadGroupJoinNotifications(
        group.id
      );

    if (requests.length > 0) {
      hasPendingRequests = true;
    }

  }

  saveState();

  /*
   * If a new request is found while the
   * admin is already inside SimpoChat,
   * refresh the current screen so the
   * notification state becomes visible.
   */
  if (hasPendingRequests) {

    if (
      state.screen ===
      "group-profile"
    ) {

      const currentGroup =
        getGroup(
          state.selectedGroup
        );

      if (
        currentGroup &&
        isGroupAdmin(
          currentGroup
        )
      ) {

        updateGroupNotificationDot(
          currentGroup.id
        );

      }

    }

  }

}


function startGlobalJoinRequestRefresh() {

  if (
    globalJoinRequestRefreshTimer
  ) {
    return;
  }

  checkAdminJoinRequests();

  globalJoinRequestRefreshTimer =
    setInterval(
      () => {
        checkAdminJoinRequests();
      },
      5000
    );

}


function stopGlobalJoinRequestRefresh() {

  if (
    globalJoinRequestRefreshTimer
  ) {

    clearInterval(
      globalJoinRequestRefreshTimer
    );

  }

  globalJoinRequestRefreshTimer =
    null;

}

/* ---------------------------------------------------------
   REVIEW GROUP JOIN REQUEST
   --------------------------------------------------------- */

async function reviewGroupJoinRequest(
  groupId,
  requestId,
  decision
) {

  if (
    !groupId ||
    !requestId ||
    ![
      "approved",
      "rejected"
    ].includes(decision)
  ) {
    return {
      success: false,
      message:
        "Invalid join request."
    };
  }

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {
    return {
      success: false,
      message:
        "Your SimpoChat session has expired."
    };
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action:
              "review_group_join_request",

            group_id:
              groupId,

            request_id:
              requestId,

            decision:
              decision
          })
        }
      );

    const data =
      await response.json();

    if (
      !response.ok ||
      data.allowed !== true
    ) {
      return {
        success: false,
        message:
          data.message ||
          "Unable to review this request."
      };
    }

    /*
     * Refresh the notification list so the
     * red notification dot disappears when
     * there are no remaining pending requests.
     */
    await loadGroupJoinNotifications(
      groupId
    );

    return {
      success: true,
      message:
        data.message ||
        (
          decision === "approved"
            ? "Member approved."
            : "Request declined."
        )
    };

  } catch (error) {

    console.error(
      "Join request review failed:",
      error
    );

    return {
      success: false,
      message:
        "Unable to process the request right now."
    };
  }
}

/* ---------------------------------------------------------
   OPEN GROUP JOIN NOTIFICATIONS
   --------------------------------------------------------- */

async function openGroupNotifications(groupId) {
   
  const requestUserId =
    state.currentUser?.id || null;
   
  const group = getGroup(groupId);

  if (!group) {
    return;
  }

  if (!isGroupAdmin(group)) {
    return;
  }

  const allowed =
    group.approval_mode === "admins" ||
    group.creatorId ===
      state.currentUser?.id;

  if (!allowed) {
    return;
  }

  const requests =
    await loadGroupJoinNotifications(
      groupId
    );
   
  // Do not open an outdated notification screen.
  if (
    state.screen !== "group-profile" ||
    String(state.selectedGroup) !==
      String(groupId) ||
    String(state.currentUser?.id) !==
      String(requestUserId) ||
    !getGroup(groupId) ||
    !isGroupAdmin(getGroup(groupId))
  ) {
    return;
  }
   
  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            Join Requests
          </div>

          <button
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>

        </div>


        <div class="member-list">

          ${
            requests.length
              ? requests
                  .map(
                    request => `

                      <div
                        class="member-row"
                      >

                        <span
                          class="member-avatar"
                          style="--h:${randomHue()}"
                        >
                          ${esc(
                            request.avatar ||
                            request.name
                              ?.charAt(0)
                              ?.toUpperCase() ||
                            "?"
                          )}
                        </span>


                        <span
                          class="member-copy"
                        >

                          <strong>
                            ${esc(
                              request.name ||
                              "SimpoChat user"
                            )}
                          </strong>

                          <small>
                            Wants to join
                            this group
                          </small>

                        </span>


                        <button
                          class="primary-btn"
                          data-action="review-join-request"
                          data-request-id="${esc(
                            request.id
                          )}"
                          data-request-decision="approved"
                        >
                          ✓
                        </button>


                        <button
                          class="secondary-btn"
                          data-action="review-join-request"
                          data-request-id="${esc(
                            request.id
                          )}"
                          data-request-decision="rejected"
                        >
                          ×
                        </button>

                      </div>

                    `
                  )
                  .join("")
              : `
                  <div
                    class="empty-state"
                  >
                    No pending join requests.
                  </div>
                `
          }

        </div>

      </div>

    </div>

  `;
}

function isStarred(id) {
  return safeArray(state.starred).includes(id);
}

function isArchived(id) {
  return safeArray(state.archived).includes(id);
}

/* ---------------------------------------------------------
   ⭐ STAR FUNCTIONS
   --------------------------------------------------------- */

function addStar(id) {
  if (
    getGroup(id) &&
    !isStarred(id)
  ) {
    state.starred.push(id);
  }
}

function removeStar(id) {
  state.starred =
    safeArray(state.starred).filter(
      groupId => groupId !== id
    );
}

function toggleStar(id) {
  if (!getGroup(id)) {
    return;
  }

  if (isStarred(id)) {
    removeStar(id);
  } else {
    addStar(id);
  }

  saveState();
}

/* ---------------------------------------------------------
   ARCHIVE FUNCTIONS
   --------------------------------------------------------- */

function archiveGroup(id) {
  if (
    getGroup(id) &&
    !isArchived(id)
  ) {
    state.archived.push(id);
  }
}

function unarchiveGroup(id) {
  state.archived =
    safeArray(state.archived).filter(
      groupId => groupId !== id
    );
}

/* ---------------------------------------------------------
   GROUP VISIBILITY
   --------------------------------------------------------- */

function visibleGroups() {

  let groups = [];

  if (state.screen === "archived") {
    groups = state.groups.filter(
      group => isArchived(group.id)
    );

  } else if (state.screen === "starred") {
    groups = state.groups.filter(
      group =>
        isStarred(group.id) &&
        !isArchived(group.id)
    );

  } else {
    groups = state.groups.filter(
      group => !isArchived(group.id)
    );
  }

  const filter = state.groupReadFilter || "unread";
   
  if (filter === "unread") {
    return groups.filter(group => {
      const count = Number(
        state.unseen?.[group.id] ??
        group.unseen ??
        group.unseenCount ??
        0
      );

      return count > 0;
    });
  }

  if (filter === "read") {
    return groups.filter(group => {
      const count = Number(
        state.unseen?.[group.id] ??
        group.unseen ??
        group.unseenCount ??
        0
      );

      return count === 0;
    });
  }

  return groups;
}

function renderGroupReadFilters() {

  const activeFilter =
    state.groupReadFilter || "unread";

  return `
    <div class="group-read-filters"
         role="group"
         aria-label="Group read status">

      <button
        class="${activeFilter === "unread" ? "active" : ""}"
        data-action="group-read-filter"
        data-filter="unread">
        Unread
      </button>

      <button
        class="${activeFilter === "read" ? "active" : ""}"
        data-action="group-read-filter"
        data-filter="read">
        Read
      </button>

      <button
        class="${activeFilter === "all" ? "active" : ""}"
        data-action="group-read-filter"
        data-filter="all">
        All
      </button>

    </div>
  `;
}


/* ---------------------------------------------------------
   REMOVE EXPIRED DATA
   Everything disappears after 2 days.
   --------------------------------------------------------- */

function cleanupExpired(save = true) {

  const cutoff =
    now() - MESSAGE_LIFETIME;

  let changed = false;

  Object.keys(state.messages || {})
    .forEach(groupId => {

      const before =
        safeArray(
          state.messages[groupId]
        ).length;

      state.messages[groupId] =
        safeArray(
          state.messages[groupId]
        ).filter(
          message =>
            Number(message.createdAt) >
            cutoff
        );

      if (
        before !==
        state.messages[groupId].length
      ) {
        changed = true;
      }
    });

  const beforePosts =
    state.posts.length;

  state.posts =
    safeArray(state.posts)
      .filter(
        post =>
          Number(post.createdAt) >
          cutoff
      );

  if (
    beforePosts !==
    state.posts.length
  ) {
    changed = true;
  }

  if (changed && save) {
    saveState();
  }
}

/* ---------------------------------------------------------
   HEADER
   --------------------------------------------------------- */

function setHeader(
  title = "SimpoChat",
  subtitle = ""
) {
  const brand =
    document.querySelector(".brand-name");

  const subtitleElement =
    $("#screenSubtitle");

  const isAdminScreen =
    String(state.screen || "").startsWith("admin-");

  document.body.classList.toggle(
    "admin-mode",
    isAdminScreen
  );

  if (brand) {
    brand.textContent = title;
  }

  if (subtitleElement) {
    subtitleElement.textContent = subtitle;
  }
}


/* ---------------------------------------------------------
   SCREEN NAVIGATION
   --------------------------------------------------------- */

function setScreen(name) {

  if (!name || !state) {
    return;
  }

  // Save the page being left.
  const stack =
    window.simpoChatNavigationStack;

  if (
    Array.isArray(stack) &&
    stack.length > 0
  ) {
    const current =
      stack[stack.length - 1];

    if (current && typeof current === "object") {
      current.screen = state.screen;
      current.selectedGroup =
        state.selectedGroup || null;
      current.selectedTemporaryChatId =
        state.selectedTemporaryChatId || null;
      current.temporaryChatTab =
        state.temporaryChatTab || "messages";
      current.postFilter =
        state.postFilter || "all";
      current.scrollY =
        window.scrollY ||
        document.documentElement.scrollTop ||
        0;
    }
  }

  state.previousScreen = state.screen;
  state.screen = name;

  state.selectionMode = false;
  state.selectedItems = [];

  if (typeof modalRoot !== "undefined" && modalRoot) {
    modalRoot.innerHTML = "";
  }

  saveState();
  render();
}


/* =========================================================
   SIMPOCHAT — SECTION 2/5
   RENDERING + HOME + STARRED + ARCHIVED
   ========================================================= */

/* ---------------------------------------------------------
   MAIN RENDER CONTROLLER
   --------------------------------------------------------- */

function render() {
   
  trackSimpoChatScreenNavigation();
   
  startGlobalJoinRequestRefresh();

  startProfileSync();

  cleanupExpired();

  applyTheme();

  // Show the floating + button only
  // on the group collections and Posts.

  const groupSearchFab =
    document.querySelector(".fab");

  if (groupSearchFab) {
    const allowedFabScreens = [
      "home",
      "archived",
      "starred",
      "posts"
    ];

    groupSearchFab.hidden =
      !allowedFabScreens.includes(
        state.screen
      );
  }

     const temporaryChatFab =
  document.querySelector(
    "#temporaryChatFab"
  );

if (temporaryChatFab) {
  const onHome =
    state.screen === "home";

  const deletingSelectedGroups =
    onHome &&
    state.selectionMode &&
    state.selectedItems.length > 0;

  temporaryChatFab.hidden =
    !onHome;

  /*
   * HOME:
   *
   * No groups selected:
   * → Temporary Chat button
   *
   * Groups selected:
   * → Delete button
   */
  temporaryChatFab.dataset.action =
    deletingSelectedGroups
      ? "remove-selected"
      : "open-temporary-chat";

  temporaryChatFab.setAttribute(
    "aria-label",
    deletingSelectedGroups
      ? "Delete selected groups"
      : "Temporary Chat"
  );

  temporaryChatFab.setAttribute(
    "title",
    deletingSelectedGroups
      ? "Delete selected groups"
      : "Temporary Chat"
  );

  temporaryChatFab.innerHTML =
    deletingSelectedGroups
      ? `
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          aria-hidden="true"
        >
          <path
            d="M5 7h14M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M7 7l.8 12.2a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L17 7M10 11v6M14 11v6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      `
      : `
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          aria-hidden="true"
        >
          <path
            d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linejoin="round"
          />
          <path
            d="M7.5 10h9M7.5 13.5h6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
          />
        </svg>
      `;
}

  document
    .querySelectorAll(".nav-btn")
    .forEach(button => {

      button.classList.toggle(
        "active",
        button.dataset.screen ===
          state.screen
      );

    });

  if (state.screen === "home") {
    return renderHome();
  }
   
   if (
      state.screen ===
      "temporary-chat-inbox"
   ) {
      return renderTemporaryChatInbox();
   }

  if (state.screen === "starred") {
    return renderGroupCollection(
      "starred"
    );
  }

  if (state.screen === "archived") {
    return renderGroupCollection(
      "archived"
    );
  }

  if (state.screen === "posts") {
    return renderPosts();
  }

  if (state.screen === "search") {
    return renderSearch();
  }

  if (state.screen === "settings") {
    return renderSettings();
  }

if (state.screen === "admin-dashboard") {
  void renderAdminDashboard();
  return;
}

if (state.screen === "admin-reports") {
  void renderAdminReports(
    state.adminReportFilter || "all"
  );
  return;
}

if (state.screen === "admin-search") {
  void renderAdminSearch();
  return;
}

if (
  state.screen.startsWith("admin-") &&
  state.screen !== "admin-dashboard" &&
  state.screen !== "admin-reports"
) {
  void renderAdminSection(
    state.screen.replace("admin-", "")
  );
  return;
}

  if (state.screen === "new-group") {
    return renderNewGroup();
  }

 if (state.screen === "temporary-chat") {
   return renderTemporaryChat(
      state.selectedTemporaryChatId
  );
 }

  if (state.screen === "group-chat") {
    return renderGroupChat();
  }

  if (state.screen === "group-profile") {
    return renderGroupProfile();
  }

  state.screen = "home";

  renderHome();
}


/* ---------------------------------------------------------
   HOME
   --------------------------------------------------------- */

function renderHome() {

  setHeader(
    "SimpoChat",
    "Groups you belong to"
  );

  const groups =
    visibleGroups();

  screen.innerHTML = `

    ${renderGroupReadFilters()}

    ${
      groups.length
        ? `
          <div class="group-list">
            ${groups
              .map(renderGroupCard)
              .join("")}
          </div>
        `
        : emptyGroups("home")
    }

  `;

  bindGroupCards();
   
  refreshUnreadCounts();
}


/* ---------------------------------------------------------
   STARRED / ARCHIVED COLLECTIONS
   --------------------------------------------------------- */

function renderGroupCollection(
  type
) {

  const groups =
    visibleGroups();

  const title =
    type === "starred"
      ? "Starred"
      : "Archived";

  setHeader(
    title,
    `${groups.length} group${
      groups.length === 1
        ? ""
        : "s"
    }`
  );

  screen.innerHTML = `

    ${renderGroupReadFilters()}

    ${
      groups.length
        ? `
          <div class="group-list">
            ${groups
              .map(renderGroupCard)
              .join("")}
          </div>
        `
        : emptyGroups(type)
    }

  `;

  bindGroupCards();
}


/* ---------------------------------------------------------
   EMPTY GROUP STATE
   --------------------------------------------------------- */

function emptyGroups(type) {

  let title =
    "No groups yet";

  let icon =
    "💬";

  let description =
    "Create a group or search for an existing group to join.";

  if (type === "starred") {

    title =
      "No starred groups";

    icon =
      "⭐";

    description =
      "Groups you star will appear here.";

  }

  if (type === "archived") {

    title =
      "No archived groups";

    icon =
      "🗂️";

    description =
      "Groups you archive will appear here.";

  }

  return `

    <div class="empty groups-empty">

      <div class="empty-icon">
        ${icon}
      </div>

      <h3>
        ${esc(title)}
      </h3>

      <p>
        ${esc(description)}
      </p>

      <button
        class="primary-btn"
        data-action="open-search"
      >
        Find groups
      </button>

    </div>

  `;
}


/* ---------------------------------------------------------
   GROUP CARD
   --------------------------------------------------------- */

function renderGroupCard(
  group
) {

  const selected =
    state.selectedItems
      .includes(group.id);

  const unseen =
    Number(group.unseen || 0);

  return `

    <button
      class="
        group-card
        ${selected
          ? "selected-card"
          : ""}
      "
      data-group="${esc(group.id)}"
      data-longpress="${esc(group.id)}"
    >

      ${
        state.selectionMode
          ? `
            <span
              class="
                selection-check
                ${
                  selected
                    ? "checked"
                    : ""
                }
              "
            >
              ${
                selected
                  ? "✓"
                  : ""
              }
            </span>
          `
          : ""
      }

      <span
        class="group-avatar ${group.photo ? "has-photo" : ""}"
        style="--h:${group.hue}"
      >
        ${
          group.photo
            ? `
              <img
                src="${esc(group.photo)}"
                alt="${esc(group.name)}"
              >
            `
            : esc(group.icon)
        }
      </span>

      <span class="group-copy">

        <span class="group-name">
          ${esc(group.name)}
        </span>

        <span class="group-meta">
          ${
            safeArray(
              group.category
            )
              .map(esc)
              .join(" · ")
          }
        </span>

      </span>

      ${
        unseen > 0
          ? `
            <span class="unseen">
              ${
                unseen > 99
                  ? "99+"
                  : unseen
              }
            </span>
          `
          : ""
      }

    </button>

  `;
}


/* ---------------------------------------------------------
   GROUP CARD LONG-PRESS / TAP
   --------------------------------------------------------- */

function bindGroupCards() {

  document
    .querySelectorAll(
      "[data-longpress]"
    )
    .forEach(card => {

      const startPress = () => {

        clearTimeout(
          longPressTimer
        );

        longPressTriggered =
          false;

        longPressTimer =
          setTimeout(() => {

            longPressTriggered =
              true;

            openGroupActions(
              card.dataset.longpress
            );

          }, 550);

      };


      const clearPress = () => {

        clearTimeout(
          longPressTimer
        );

      };


      card.addEventListener(
        "pointerdown",
        startPress
      );

      card.addEventListener(
        "pointerup",
        clearPress
      );

      card.addEventListener(
        "pointerleave",
        clearPress
      );

      card.addEventListener(
        "pointercancel",
        clearPress
      );


      card.addEventListener(
        "click",
        event => {

          event.preventDefault();

          if (
            longPressTriggered
          ) {

            longPressTriggered =
              false;

            return;

          }

          const id =
            card.dataset.longpress;

          if (state.selectionMode) {

            toggleSelected(id);

          } else {

            openGroup(id);

          }

        }
      );

    });
}


/* ---------------------------------------------------------
   LONG-PRESS GROUP MENU
   --------------------------------------------------------- */

function openGroupActions(
  id
) {

  const group =
    getGroup(id);

  if (!group) {
    return;
  }

  const starred =
    isStarred(id);

  const archived =
    isArchived(id);

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            ${esc(group.name)}
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <div class="menu-list">


          <!-- STAR -->

          <button
            class="menu-item"
            data-group-action="star"
            data-group-id="${esc(id)}"
          >

            <div class="menu-icon">

              ${
                starred
                  ? "★"
                  : "☆"
              }

            </div>

            <div>

              <strong>
                ${
                  starred
                    ? "Remove Star"
                    : "Star Group"
                }
              </strong>

              <span>
                Keep this group in Starred.
              </span>

            </div>

          </button>


          <!-- ARCHIVE -->

          <button
            class="menu-item"
            data-group-action="archive"
            data-group-id="${esc(id)}"
          >

            <div class="menu-icon">
              🗂️
            </div>

            <div>

              <strong>
                ${
                  archived
                    ? "Unarchive"
                    : "Archive"
                }
              </strong>

              <span>
                ${
                  archived
                    ? "Return this group to Home."
                    : "Move this group to Archived."
                }
              </span>

            </div>

          </button>


          <!-- SELECT -->

          <button
            class="menu-item"
            data-group-action="select"
            data-group-id="${esc(id)}"
          >

            <div class="menu-icon">
              ✓
            </div>

            <div>

              <strong>
                Select
              </strong>

              <span>
                Select this group for more actions.
              </span>

            </div>

          </button>


          <!-- OPEN -->

          <button
            class="menu-item"
            data-group-action="open"
            data-group-id="${esc(id)}"
          >

            <div class="menu-icon">
              →
            </div>

            <div>

              <strong>
                Open Group
              </strong>

              <span>
                Open the group chat.
              </span>

            </div>

          </button>


        </div>

      </div>

    </div>

  `;
}


/* ---------------------------------------------------------
   SELECTION MODE
   --------------------------------------------------------- */

function enterSelectionMode(
  id
) {

  state.selectionMode =
    true;

  state.selectedItems =
    [id];

  modalRoot.innerHTML = "";

  saveState();

  render();
}


function toggleSelected(
  id
) {

  state.selectionMode =
    true;

  if (
    state.selectedItems
      .includes(id)
  ) {

    state.selectedItems =
      state.selectedItems.filter(
        item => item !== id
      );

  } else {

    state.selectedItems =
      [
        ...state.selectedItems,
        id
      ];

  }


  if (
    state.selectedItems.length === 0
  ) {

    state.selectionMode =
      false;

  }

  saveState();

  render();
}


/* ---------------------------------------------------------
   SELECT ALL
   --------------------------------------------------------- */

function selectAllVisible() {

  state.selectionMode =
    true;

  state.selectedItems =
    visibleGroups()
      .map(group => group.id);

  saveState();

  render();
}


/* ---------------------------------------------------------
   UNSELECT ALL
   --------------------------------------------------------- */

function unselectAllVisible() {

  state.selectedItems =
    [];

  state.selectionMode =
    false;

  saveState();

  render();
}


/* ---------------------------------------------------------
   REMOVE SELECTED GROUPS
   --------------------------------------------------------- */

function removeSelectedGroups() {

  const ids =
    new Set(
      state.selectedItems
    );

  if (!ids.size) {
    return;
  }

  state.groups =
    state.groups.filter(
      group =>
        !ids.has(group.id)
    );

  state.starred =
    state.starred.filter(
      id =>
        !ids.has(id)
    );

  state.archived =
    state.archived.filter(
      id =>
        !ids.has(id)
    );

  ids.forEach(id => {
    delete state.messages[id];
  });

  state.selectedItems =
    [];

  state.selectionMode =
    false;

  saveState();

  render();
}


/* ---------------------------------------------------------
   OPEN GROUP
   --------------------------------------------------------- */

async function openGroup(id) {

  const requestVersion =
    ++openGroupRequestVersion;

  const localGroup =
    getGroup(id);
   
  const previousScreenBeforeOpen =
    state.screen;

  const isManagedGroup =
    localGroup?.isOfficial === true ||
    localGroup?.isVerifiedBusiness === true ||
    localGroup?.is_official === true ||
    localGroup?.is_verified_business === true;
   
  if (!localGroup) {
    return;
  }

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {
    return;
  }

  // Show cached Official and Verified Business
  // Groups immediately while Supabase refreshes.
if (localGroup) {

  state.previousScreen =
    previousScreenBeforeOpen;

  state.selectedGroup = id;
  state.screen = "group-chat";

  // Preserve the Groups screen as the first
  // navigation destination when opening a group.
  if (
    previousScreenBeforeOpen === "home"
  ) {

    window.simpoChatNavigationStack = [
      {
        screen: "home",
        selectedGroup: null,
        selectedTemporaryChatId: null,
        temporaryChatTab: "messages",
        postFilter: "all",
        scrollY: 0
      },
      {
        screen: "group-chat",
        selectedGroup: id,
        selectedTemporaryChatId: null,
        temporaryChatTab: "messages",
        postFilter: "all",
        scrollY: 0
      }
    ];

    window.simpoChatLastTrackedScreen =
      "group-chat";

  } else {

    trackSimpoChatScreenNavigation();

  }
     
    state.selectionMode = false;
    state.selectedItems = [];

    saveState();
    renderGroupChat();
    startGroupMessageRefresh(id);
  }

  try {

    /*
     * Always get the authoritative group
     * from Supabase before opening it.
     *
     * This makes group information,
     * group photo and member profile
     * photos come from the server.
     */
    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action: "get_group",
            group_id: id
          })
        }
      );

    const data =
      await response.json();

     // Ignore this response if the user has left
     // or another group-opening request has started.
     if (
        requestVersion !== openGroupRequestVersion ||
        state.screen !== "group-chat" ||
        state.selectedGroup !== id
     ) {
        return;
     }
    
     if (
      !response.ok ||
      data.allowed !== true ||
      !data.group
    ) {

      throw new Error(
        data.message ||
        "Unable to open this group."
      );

    }

    const remoteGroup =
      data.group;

    /*
     * Build the group from the
     * authoritative Supabase data.
     */
    const group = {

      id:
        remoteGroup.id,

      name:
        remoteGroup.name ||
        localGroup.name,

      icon:
        remoteGroup.icon ||
        localGroup.icon,

      hue:
        localGroup.hue ??
        randomHue(),

      category:
        safeArray(
          remoteGroup.category
        ),

      /*
       * IMPORTANT:
       * The group photo comes directly
       * from Supabase photo_url.
       */
      photo:
        remoteGroup.photo_url ||
        localGroup.photo ||
        "",

      creatorId:
        remoteGroup.creator_id ||
        remoteGroup.created_by ||
        localGroup.creatorId ||
        "",
       
      isOfficial:
        remoteGroup.is_official === true ||
        localGroup.isOfficial === true ||
        localGroup.is_official === true,

      isVerifiedBusiness:
        remoteGroup.is_verified_business === true ||
        localGroup.isVerifiedBusiness === true ||
        localGroup.is_verified_business === true,
       
      approval_mode:
        remoteGroup.approval_mode ||
        remoteGroup.join_approval ||
        localGroup.approval_mode ||
        localGroup.joinApproval ||
        "creator",

      join_mode:
        remoteGroup.join_mode ||
        remoteGroup.join_policy ||
        localGroup.join_mode ||
        localGroup.joinPolicy ||
        "open",

      admin:
        localGroup.admin === true,

      unseen:
        0,

      /*
       * Build every member from the
       * authoritative Supabase record.
       */
      members:
        safeArray(
          remoteGroup.members
        ).map(
          member => {

            const memberName =
              member.name ||
              "Member";

            const memberAvatarUrl =
              member.avatar_url ||
              member.avatarImage ||
              "";

            return {

              id:
                member.id,

              name:
                memberName,

              /*
               * Keep the real profile
               * image when Supabase has one.
               */
              avatarImage:
                memberAvatarUrl,

              /*
               * Keep the letter as the
               * fallback when there is
               * no profile image.
               */
              avatar:
                member.avatar ||
                memberName
                  .charAt(0)
                  .toUpperCase(),

              hue:
                member.hue ??
                randomHue(),

              role:
                member.role ||
                "member"

            };

          }
        )

    };

    /*
     * Make sure creator/admin status
     * is based on the authoritative
     * Supabase member list.
     */
    const currentMember =
      group.members.find(
        member =>
          member.id ===
          state.currentUser?.id
      );

    if (
      currentMember?.role === "creator" ||
      currentMember?.role === "admin"
    ) {

      group.admin = true;

    }

    /*
     * Replace the local group with
     * the authoritative Supabase copy.
     */
    state.groups =
      safeArray(
        state.groups
      ).filter(
        existing =>
          existing.id !==
          group.id
      );

    state.groups.unshift(
      group
    );

    state.selectedGroup =
      group.id;

    group.unseen =
      0;

    state.previousScreen =
       previousScreenBeforeOpen;
     
    state.screen =
      "group-chat";

    state.selectionMode =
      false;

    state.selectedItems =
      [];

    saveState();

    /*
     * Load the real messages from
     * Supabase before displaying
     * the group chat.
     */
    await loadGroupMessages(
      group.id
    );

   if (
      requestVersion !== openGroupRequestVersion ||
      state.screen !== "group-chat" ||
      state.selectedGroup !== group.id
   ) {

      return;

    }
     
    await markGroupAsRead(group.id);
     
     // Stop if the user left while the server request was running.
     if (
       requestVersion !== openGroupRequestVersion ||
       state.screen !== "group-chat" ||
       state.selectedGroup !== group.id
     ) {
       return;
     }
     
     // Remember the user's current reading position.
     const messagesScrollRoot =
       document.querySelector("#messages");

     const previousScrollTop =
       messagesScrollRoot
         ? messagesScrollRoot.scrollTop
         : 0;

     const wasNearBottom =
       messagesScrollRoot &&
       (
         messagesScrollRoot.scrollHeight -
         (
           messagesScrollRoot.scrollTop +
           messagesScrollRoot.clientHeight
         )
       ) <= 80;

     // Rebuild without automatically jumping to the bottom.
     renderGroupChat({
       autoScroll: false
     });

     // Restore the user's position after rendering.
     requestAnimationFrame(() => {

       const currentMessagesScrollRoot =
         document.querySelector("#messages");

       if (
         !currentMessagesScrollRoot ||
         state.screen !== "group-chat" ||
         state.selectedGroup !== group.id
       ) {
         return;
       }

       if (wasNearBottom) {
         currentMessagesScrollRoot.scrollTop =
           currentMessagesScrollRoot.scrollHeight;
       } else {
         currentMessagesScrollRoot.scrollTop =
           previousScrollTop;
       }

     });

    startGroupMessageRefresh(
      group.id
    );

  } catch (error) {

    console.error(
      "SimpoChat openGroup error:",
      error
    );

    /*
     * Do not pretend that the local
     * copy is current if Supabase
     * could not be reached.
     */
    alert(
      error?.message ||
      "Unable to open this group right now."
    );

  }

}

/* ---------------------------------------------------------
   NEW GROUP SCREEN
   --------------------------------------------------------- */

function renderNewGroup() {
   
   pendingNewGroupPhoto = "";
   
   setHeader(
      "New Group",
      "Create a group"
   );

  screen.innerHTML = `

    <form id="newGroupForm">


      <!-- GROUP NAME -->

    <div class="field">
      
      <label for="newGroupName">
        Group name
      </label>
      
      <input
        id="newGroupName"
        maxlength="80"
        autocomplete="off"
        placeholder="Enter group name"
        required
      >
      
      <div
        id="groupNameFeedback"
        class="group-name-feedback"
        aria-live="polite"
      ></div>
  
   </div>


      
      <!-- GROUP PHOTO -->

      <div class="field">

        <label>
          Group photo
        </label>

        <div class="group-photo-picker">

          <div
            class="group-photo-preview"
            id="newGroupPhotoPreview"
            style="--h:265"
          >
            <span id="newGroupPhotoLetter">G</span>
          </div>

          <div class="group-photo-picker-actions">

            <label class="secondary-btn group-photo-button">
              Choose photo

              <input
                id="newGroupPhotoInput"
                type="file"
                accept="image/*"
                hidden
              >
            </label>

            <button
              type="button"
              class="secondary-btn"
              id="removeNewGroupPhoto"
              hidden
            >
              Remove
            </button>

          </div>

          <div class="form-note">
            Add a photo for your group. You can also change it later from Group Profile.
          </div>

        </div>

      </div>

      <!-- CATEGORIES -->

      <div class="field">

        <label>
          Categories
        </label>

        <div
          class="category-picker"
          id="categoryPicker"
        >

          <!-- FIRST CATEGORIES -->

          <div
            class="category-grid"
            id="categoryGrid"
          >

            ${CATEGORIES
              .slice(0, 4)
              .map(category => `

                <button
                  type="button"
                  class="category-option"
                  data-cat="${esc(category)}"
                >
                  ${esc(category)}
                </button>

              `)
              .join("")}

          </div>


          <!-- MORE CATEGORIES BUTTON -->

          <button
            type="button"
            class="category-more-btn"
            id="moreCategoriesToggle"
            aria-expanded="false"
          >
            More categories
          </button>


          <!-- REMAINING CATEGORIES -->

          <div
            class="category-grid category-grid-more"
            id="moreCategories"
            hidden
          >

            ${CATEGORIES
              .slice(4)
              .map(category => `

                <button
                  type="button"
                  class="category-option"
                  data-cat="${esc(category)}"
                >
                  ${esc(category)}
                </button>

              `)
              .join("")}

          </div>

        </div>

      </div>


      <!-- GROUP ACCESS -->

      <div class="field">

        <label>
          Group access
        </label>

        <div class="group-setting-options">

          <label class="group-setting-option">

            <input
              type="radio"
              name="joinPolicy"
              value="open"
              checked
            >

            <span>

              <strong>
                Anyone can join
              </strong>

              <small>
                People can join the group without approval.
              </small>

            </span>

          </label>


          <label class="group-setting-option">

            <input
              type="radio"
              name="joinPolicy"
              value="approval"
            >

            <span>

              <strong>
                Approval required
              </strong>

              <small>
                People must request to join before becoming members.
              </small>

            </span>

          </label>

        </div>

      </div>


      <!-- JOIN APPROVAL AUTHORITY -->

      <div
        class="field"
        id="joinApprovalField"
        hidden
      >

        <label>
          Who can approve join requests?
        </label>

        <div class="group-setting-options">

          <label class="group-setting-option">

            <input
              type="radio"
              name="joinApproval"
              value="any-admin"
              checked
            >

            <span>

              <strong>
                Any admin
              </strong>

              <small>
                Any group administrator can approve requests.
              </small>

            </span>

          </label>


          <label class="group-setting-option">

            <input
              type="radio"
              name="joinApproval"
              value="creator-only"
            >

            <span>

              <strong>
                Creator only
              </strong>

              <small>
                Only the original group creator can approve requests.
              </small>

            </span>

          </label>

        </div>

      </div>


      <!-- ACTIONS -->

      <div class="new-group-actions">

        <button
          class="primary-btn"
          type="submit"
        >
          Create Group
        </button>


        <button
          class="secondary-btn"
          type="button"
          data-action="back"
        >
          Cancel
        </button>

      </div>


    </form>

  `;


   
  /* ---------------------------------------------------------
     GROUP PHOTO PICKER
     --------------------------------------------------------- */

  const newGroupPhotoInput =
    $("#newGroupPhotoInput");

  const newGroupPhotoPreview =
    $("#newGroupPhotoPreview");

  const newGroupPhotoLetter =
    $("#newGroupPhotoLetter");

  const removeNewGroupPhoto =
    $("#removeNewGroupPhoto");

  if (
    newGroupPhotoInput &&
    newGroupPhotoPreview &&
    newGroupPhotoLetter
  ) {

    newGroupPhotoInput.addEventListener(
      "change",
      async () => {

        const file =
          newGroupPhotoInput.files?.[0];

        if (!file) {
          return;
        }

        if (!file.type.startsWith("image/")) {
          alert("Please choose an image.");
          newGroupPhotoInput.value = "";
          return;
        }

        try {

          const croppedFile =
            await window.simpoOpenSquarePhotoCropper(file);

          if (!croppedFile) {
            newGroupPhotoInput.value = "";
            return;
          }

          const reader =
            new FileReader();

          reader.onload = () => {

            pendingNewGroupPhoto =
              String(reader.result || "");

            newGroupPhotoPreview.style.backgroundImage =
              `url("${pendingNewGroupPhoto}")`;

            newGroupPhotoPreview.classList.add(
              "has-photo"
            );

            newGroupPhotoLetter.hidden = true;

            if (removeNewGroupPhoto) {
              removeNewGroupPhoto.hidden = false;
            }

          };

          reader.onerror = () => {
            alert("Unable to prepare the cropped group photo.");
            newGroupPhotoInput.value = "";
          };

          reader.readAsDataURL(croppedFile);

        } catch (error) {

          console.error(
            "New group photo cropping failed:",
            error
          );

          alert(
            error.message || "Unable to crop group photo."
          );

          newGroupPhotoInput.value = "";

        }

      }
    );

  }

  if (removeNewGroupPhoto) {

    removeNewGroupPhoto.addEventListener(
      "click",
      () => {

        pendingNewGroupPhoto = "";

        if (newGroupPhotoInput) {
          newGroupPhotoInput.value = "";
        }

        if (newGroupPhotoPreview) {
          newGroupPhotoPreview.style.backgroundImage =
            "";
          newGroupPhotoPreview.classList.remove(
            "has-photo"
          );
        }

        if (newGroupPhotoLetter) {
          newGroupPhotoLetter.hidden = false;
        }

        removeNewGroupPhoto.hidden = true;

      }
    );

  }

  /*
   * CATEGORY SELECTION
   * Maximum = 3.
   */

  document
    .querySelectorAll(
      "[data-cat]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          const selected =
            [
              ...document
                .querySelectorAll(
                  "[data-cat].selected"
                )
            ];


          /*
           * Unselect category.
           */

          if (
            button.classList.contains(
              "selected"
            )
          ) {

            button.classList.remove(
              "selected"
            );

            return;
          }


          /*
           * Maximum of 3 categories.
           */

          if (
            selected.length >= 3
          ) {

            alert(
              "You can select up to 3 categories."
            );

            return;
          }


          button.classList.add(
            "selected"
          );

        }
      );

    });


  /*
   * MORE CATEGORIES
   */

  const moreCategoriesToggle =
    $("#moreCategoriesToggle");

  const moreCategories =
    $("#moreCategories");


  if (
    moreCategoriesToggle &&
    moreCategories
  ) {

    moreCategoriesToggle.addEventListener(
      "click",
      () => {

        const opening =
          moreCategories.hidden;


        moreCategories.hidden =
          !opening;


        moreCategoriesToggle.textContent =
          opening
            ? "Hide categories"
            : "More categories";


        moreCategoriesToggle.setAttribute(
          "aria-expanded",
          String(opening)
        );

      }
    );

  }


  /*
   * GROUP ACCESS
   *
   * Approval options only appear when
   * "Approval required" is selected.
   */

  const joinPolicyInputs =
    document.querySelectorAll(
      'input[name="joinPolicy"]'
    );

  const joinApprovalField =
    $("#joinApprovalField");


  joinPolicyInputs.forEach(
    input => {

      input.addEventListener(
        "change",
        () => {

          const approvalRequired =
            input.value === "approval" &&
            input.checked;


          if (joinApprovalField) {

            joinApprovalField.hidden =
              !approvalRequired;

          }

        }
      );

    }
  );


  /*
   * FORM SUBMIT
   *
   * Handle submit directly so the Create Group
   * button works reliably on mobile.
   */

  const form =
    $("#newGroupForm");


  if (form) {

    form.addEventListener(
      "submit",
      event => {

        event.preventDefault();

        createGroup();

      }
    );

  }

}


/* ---------------------------------------------------------
   LIVE GROUP NAME AVAILABILITY CHECK
   --------------------------------------------------------- */

let groupNameCheckTimer = null;
let groupNameCheckNumber = 0;

document.addEventListener("input", event => {
  if (!event.target || event.target.id !== "newGroupName") {
    return;
  }

  const input = event.target;
  const feedback = document.getElementById("groupNameFeedback");

  if (!feedback) return;

  clearTimeout(groupNameCheckTimer);

  const name = input.value.trim();
  const checkNumber = ++groupNameCheckNumber;

  feedback.replaceChildren();

  if (name.length < 2) return;

  groupNameCheckTimer = setTimeout(async () => {
    const sessionToken =
      localStorage.getItem(SESSION_TOKEN_KEY);

    if (!sessionToken) return;

    try {
      const response = await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${sessionToken}`
          },
          body: JSON.stringify({
            action: "check_group_name",
            name
          })
        }
      );

      const data = await response.json();

      if (
        checkNumber !== groupNameCheckNumber ||
        input.value.trim() !== name
      ) return;

      feedback.replaceChildren();

      if (!response.ok) return;

      if (data.available === false) {
        const warning = document.createElement("div");

        warning.className = "group-name-conflict";
        warning.textContent = "Group already created";

        feedback.appendChild(warning);
         const suggestionLabel =
            document.createElement("div");

         suggestionLabel.className =
            "group-name-suggestion-label";

         suggestionLabel.textContent =
            "Available name options — choose one:";

         feedback.appendChild(suggestionLabel);

         const suggestions =
            document.createElement("div");

        suggestions.className =
          "group-name-suggestions";

        (data.suggestions || []).slice(0, 3)
          .forEach(suggestion => {
            const option =
              document.createElement("button");

            option.type = "button";
            option.className =
              "group-name-suggestion";

            option.textContent = suggestion;

            option.addEventListener("click", () => {
              input.value = suggestion;
              feedback.replaceChildren();
              input.focus();
              input.dispatchEvent(
                new Event("input", { bubbles: true })
              );
            });

            suggestions.appendChild(option);
          });

        feedback.appendChild(suggestions);
      }

    } catch (error) {
      console.error(
        "Group name check failed:",
        error
      );
    }
  }, 450);
});


/* ---------------------------------------------------------
   CREATE GROUP
   --------------------------------------------------------- */

async function createGroup() {

  const input =
    $("#newGroupName");

  if (!input) {
    return;
  }

  const name =
    input.value.trim();

  const categories =
    [
      ...document
        .querySelectorAll(
          "[data-cat].selected"
        )
    ]
      .map(
        button =>
          button.dataset.cat
      )
      .filter(Boolean);

  const joinPolicyInput =
    document.querySelector(
      'input[name="joinPolicy"]:checked'
    );

  const joinPolicy =
    joinPolicyInput
      ? joinPolicyInput.value
      : "open";

  const joinApprovalInput =
    document.querySelector(
      'input[name="joinApproval"]:checked'
    );

  const joinApproval =
    joinApprovalInput
      ? joinApprovalInput.value
      : "any-admin";

  if (!name) {
    alert(
      "Enter a group name."
    );
    input.focus();
    return;
  }

  if (categories.length < 1) {
    alert(
      "Select at least 1 category."
    );
    return;
  }

  if (categories.length > 3) {
    alert(
      "Select no more than 3 categories."
    );
    return;
  }

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {
    alert(
      "Your SimpoChat session is not available. Please try again."
    );
    return;
  }

  const createButton =
    document.querySelector(
      "[data-action='create-group']"
    );

  if (createButton) {
    createButton.disabled = true;
    createButton.textContent =
      "Creating...";
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
             
             action:
                "create_group",
             
             name,
             
             categories,
             
             join_policy:
                joinPolicy,
             
             approval_mode:
                joinApproval ===
                "creator-only"
                ? "creator"
                : "admins",
             
             photo_data_url:
                pendingNewGroupPhoto ||
                
                ""
          })
        }
      );

    const data =
      await response.json();

    if (
      !response.ok ||
      !data.group
    ) {
      const feedback =
        $("#groupNameFeedback");

      if (
        response.status === 409 &&
        Array.isArray(data.suggestions) &&
        feedback
      ) {
        feedback.replaceChildren();

        const warning =
          document.createElement("div");

        warning.className =
          "group-name-conflict";

        warning.textContent =
          "Group already created";

        feedback.appendChild(warning);
         const suggestionLabel =
            document.createElement("div");
         
         suggestionLabel.className =
            "group-name-suggestion-label";
         
         suggestionLabel.textContent =
            "Available name options — choose one:";
         
        feedback.appendChild(suggestionLabel);

        const suggestions =
          document.createElement("div");

        suggestions.className =
          "group-name-suggestions";

        data.suggestions
          .slice(0, 3)
          .forEach(suggestion => {
            const option =
              document.createElement("button");

            option.type = "button";

            option.className =
              "group-name-suggestion";

            option.textContent =
              String(suggestion);

            option.addEventListener("click", () => {
              input.value =
                String(suggestion);

              feedback.replaceChildren();
              input.focus();
            });

            suggestions.appendChild(option);
          });

        if (suggestions.children.length) {
          feedback.appendChild(suggestions);

          input.addEventListener(
            "input",
            () => feedback.replaceChildren(),
            { once: true }
          );

          return;
        }
      }

      throw new Error(
        data.message ||
        "Unable to create group."
      );
    }

    const remote =
      data.group;

    const group = {

      id:
        remote.id,

      name:
        remote.name ||
        name,

      icon:
        remote.icon ||
        name
          .charAt(0)
          .toUpperCase(),

      hue:
        randomHue(),

      category:
        safeArray(
          remote.category
        ).length
          ? safeArray(
              remote.category
            )
          : categories,

      photo:
        pendingNewGroupPhoto ||
        remote.photo_url ||
        "",

      creatorId:
        remote.creator_id ||
        remote.created_by ||
        state.currentUser.id,

      admin:
        true,

      joinPolicy:
        remote.join_policy ||
        remote.join_mode ||
        joinPolicy,

      joinApproval:
        remote.join_approval ||
        remote.approval_mode ||
        (
          joinApproval ===
          "creator-only"
            ? "creator"
            : "admins"
        ),

      unseen:
        0,

      members: [

        {
          id:
            state.currentUser.id,

          name:
            state.currentUser.name,

          avatar:
            state.currentUser.avatar,

          avatarImage:
            state.currentUser.avatarImage ||
            "",

          hue:
            state.currentUser.hue
        }

      ]

    };

    /*
     * Replace any local copy of
     * this same server group.
     */

    state.groups =
      safeArray(
        state.groups
      ).filter(
        existing =>
          existing.id !==
          group.id
      );

    state.groups.unshift(
      group
    );

    state.messages[group.id] =
      [];

    state.selectedGroup =
      group.id;

    state.previousScreen =
      "home";

    state.screen =
      "group-profile";

    state.selectionMode =
      false;

    state.selectedItems =
      [];

    pendingNewGroupPhoto =
      "";

    if (
      typeof modalRoot !==
      "undefined"
    ) {
      modalRoot.innerHTML =
        "";
    }

    saveState();

    render();

  } catch (error) {

    console.error(
      "SimpoChat group creation failed:",
      error
    );

    alert(
      error?.message ||
      "Unable to create group right now."
    );

  } finally {

    if (createButton) {
      createButton.disabled =
        false;

      createButton.textContent =
        "Create Group";
    }

  }
}

/* =========================================================
   SIMPOCHAT — SECTION 3/5
   GROUP CHAT + GROUP PROFILE + MESSAGES + CHAT ACTIONS
   ========================================================= */


/* Restore locally saved voice recordings after a reload. */
async function simpoRestoreOfflineVoiceMessages(groupId) {
  const messages = safeArray(state.messages[groupId]);

  for (const message of messages) {
    if (
      message.type !== "voice" ||
      !message.localAudioKey
    ) {
      continue;
    }

    try {
      const audioBlob = await simpoGetOfflineAudio(
        message.localAudioKey
      );

      if (audioBlob) {
        if (
          message.mediaUrl &&
          message.mediaUrl.startsWith("blob:")
        ) {
          URL.revokeObjectURL(message.mediaUrl);
        }

        message.mediaUrl = URL.createObjectURL(audioBlob);
      } else {
        message.mediaUrl = "";
      }
    } catch (error) {
      console.warn(
        "Unable to restore offline voice recording:",
        error
      );
    }
  }

  saveState();
  return messages;
}

async function loadGroupMessages(groupId) {

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken || !groupId) {
    return [];
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            Authorization:
              `Bearer ${sessionToken}`,

            "Content-Type":
              "application/json"
          },

          body: JSON.stringify({
            action: "list_messages",
            group_id: groupId
          })
        }
      );

    const data =
      await response.json();

    if (
      !response.ok ||
      !data.allowed ||
      !Array.isArray(data.messages)
    ) {
      throw new Error(
        data.message ||
        "Unable to load messages."
      );
    }
     
const serverMessages =
  data.messages.map(message => {

    const contentType =
      message.content_type === "audio"
        ? "voice"
        : message.content_type === "photos"
          ? "media"
          : message.content_type === "document"
            ? "document"
            : "text";

    const rawMedia = Array.isArray(message.media_urls)
      ? message.media_urls
      : [];

    const mediaUrls = rawMedia.filter(
      url => typeof url === "string" && url
    );

    const documentInfo =
      contentType === "document"
        ? (
            rawMedia.find(
              item =>
                item &&
                typeof item === "object" &&
                typeof item.url === "string"
            ) || null
          )
        : null;
     
    const mappedType =
      contentType === "document" &&
      String(documentInfo?.mime_type || "").toLowerCase().startsWith("audio/")
        ? "audio-file"
        : contentType;

    return {
      id: message.id,
      clientMessageId: message.client_message_id || null,
      member: message.sender_id,
      sender: message.sender || null,
      text: message.text || "",
      type: mappedType,

      media: mediaUrls.map(url => ({
        type: "image",
        url
      })),

      document: documentInfo,

      mediaUrl: message.media_url || "",
      durationSeconds: message.duration_seconds || null,
      createdAt: message.created_at,
      read: true,
      replyTo: message.reply_to || null,
      expiresAt: message.expires_at
    };

  });

/* Keep messages that have not reached the server. */
const localUnsentMessages =
  safeArray(state.messages[groupId]).filter(
    message => message.pending || message.failed
  );

/* Combine server messages with locally saved unsent messages. */
state.messages[groupId] = [
  ...serverMessages,
  ...localUnsentMessages.filter(
    localMessage =>
      !serverMessages.some(
        serverMessage =>
          serverMessage.id === localMessage.id ||
          serverMessage.clientMessageId === localMessage.id
      )
  )
];

    await simpoRestoreOfflineVoiceMessages(groupId);

    return state.messages[groupId];

  } catch (error) {

    console.error(
      "SimpoChat loadGroupMessages error:",
      error
    );

    return await simpoRestoreOfflineVoiceMessages(groupId);

  }
}


let groupMessageRefreshTimer = null;

function startGroupMessageRefresh(groupId) {

  stopGroupMessageRefresh();

  groupMessageRefreshTimer =
    setInterval(async () => {

      if (
        state.screen !== "group-chat" ||
        state.selectedGroup !== groupId
      ) {
        stopGroupMessageRefresh();
        return;
      }

      const scrollRoot =
         document.querySelector("#messages") ||
         document.scrollingElement ||
         document.documentElement;


      const previousScrollTop =
        scrollRoot
          ? scrollRoot.scrollTop
          : 0;

      const wasNearBottom =
        scrollRoot &&
        (
          scrollRoot.scrollHeight -
          (
            scrollRoot.scrollTop +
            scrollRoot.clientHeight
          )
        ) <= 80;

      const previousMessages =
        safeArray(
          state.messages[groupId]
        );

      const previousSignature =
        previousMessages
          .map(
            message =>
              `${message.id}:${message.createdAt}`
          )
          .join("|");

      const messages =
        await loadGroupMessages(
          groupId
        );

      const newSignature =
        safeArray(messages)
          .map(
            message =>
              `${message.id}:${message.createdAt}`
          )
          .join("|");

      /*
       * Nothing changed.
       * Do not rebuild the chat.
       */
      if (
        previousSignature ===
        newSignature
      ) {
        return;
      }

      if (
        state.screen === "group-chat" &&
        state.selectedGroup === groupId
      ) {

        renderGroupChat({
          autoScroll:
            wasNearBottom
        });

        /*
         * If the user was reading older
         * messages, restore their exact
         * previous position.
         */
        if (!wasNearBottom) {

          requestAnimationFrame(
            () => {

              const currentScrollRoot =
                document.querySelector("#messages");

              // Restore only if this group is still open.
              if (
                currentScrollRoot &&
                state.screen === "group-chat" &&
                state.selectedGroup === groupId
              ) {
                currentScrollRoot.scrollTop =
                  previousScrollTop;
              }

            }
          );

        }

      }

    }, 600);
}

function stopGroupMessageRefresh() {

  if (groupMessageRefreshTimer) {

    clearInterval(
      groupMessageRefreshTimer
    );

    groupMessageRefreshTimer =
      null;
  }
}


/* ---------------------------------------------------------
   GROUP CHAT
   --------------------------------------------------------- */

function renderGroupChat(
  options = {}
) {

  const existingMessageInput =
    document.querySelector("#messageInput");

  const savedMessageDraft =
    existingMessageInput?.dataset.groupId === state.selectedGroup
      ? existingMessageInput.value
      : "";

  const shouldRestoreMessageFocus =
    existingMessageInput?.dataset.groupId === state.selectedGroup &&
    document.activeElement === existingMessageInput;

  const temporaryChatFab =
    document.querySelector(
      "#temporaryChatFab"
    );

  if (temporaryChatFab) {
    temporaryChatFab.hidden = true;
  }

  const autoScroll =
    options.autoScroll !== false;

  const group =
    getGroup(state.selectedGroup);

  if (!group) {

    state.screen =
      "home";

    saveState();

    return render();

  }

const isManagedAnnouncementGroup =
  group.isOfficial === true ||
  group.isVerifiedBusiness === true ||
  group.is_official === true ||
  group.is_verified_business === true;
   
  const canManageAnnouncementGroup =
    isManagedAnnouncementGroup && isGroupAdmin(group);

  const isOrdinaryAnnouncementMember =
    isManagedAnnouncementGroup && !canManageAnnouncementGroup;

  setHeader(
    group.name,
    ""
  );


  const messages =
    safeArray(
      state.messages[group.id]
    );


  screen.innerHTML = `

    <div class="chat-screen">


      <!-- STICKY CHAT HEADER -->

      <div class="chat-sticky-header">


        <!-- GROUP HEADER -->

        <div class="chat-header">


          <button
            class="icon-btn"
            data-action="back"
            aria-label="Back"
          >
            ‹
          </button>


          ${
            isOrdinaryAnnouncementMember
              ? `<div class="chat-header-main chat-header-main-static">`
              : `<button class="chat-header-main" data-action="group-profile">`
          }

            <span class="group-avatar small ${group.photo ? "has-photo" : ""}" style="--h:${group.hue}">
              ${
                group.photo
                  ? `<img src="${group.photo}" alt="${esc(group.name)}">`
                  : esc(group.icon)
              }
            </span>

            <span class="chat-header-copy">
              <strong>${esc(group.name)}</strong>
              <span>${group.members.length} members</span>
            </span>

          ${isOrdinaryAnnouncementMember ? "</div>" : "</button>"}

          <div class="chat-header-actions">
            ${
              isManagedAnnouncementGroup
                ? (
                    isOrdinaryAnnouncementMember
                      ? `<button type="button" class="danger-btn chat-leave-group-btn" data-action="leave-group">Leave Group</button>`
                      : ""
                  )
                : `
                    <button class="icon-btn" data-action="voice-call">☎</button>
                    <button class="icon-btn" data-action="video-call">▣</button>
                    <button class="icon-btn" data-action="chat-menu">⋮</button>
                  `
            }
          </div>

        </div>

        ${
          isManagedAnnouncementGroup
            ? ""
            : `
              <button class="view-post-bar" data-action="group-posts">
                <span>◉</span>
                <strong>View Post</strong>
                <span>›</span>
              </button>
            `
        }

      </div>


      <!-- MESSAGES -->

      <div
        class="messages"
        id="messages"
      >

        ${
          messages.length
            ? messages
                .map(
                  message =>
                    renderMessage(
                      message,
                      group
                    )
                )
                .join("")
            : `
              <div class="empty chat-empty">

                <div class="empty-icon">
                  💬
                </div>

                <h3>
                  No messages yet
                </h3>

                <p>
                  Start the conversation.
                </p>

              </div>
            `
        }

      </div>
      
      
      <button
      type="button"
      class="chat-scroll-down"
      id="chatScrollDown"
      aria-label="Go to newest messages"
      title="Newest messages"
      >
      ⌄
      </button>


      <!-- MESSAGE INPUT -->
      ${
        isOrdinaryAnnouncementMember
          ? ""
          : `
      ${
  pendingReplyMessageId
    ? (() => {

        const replyMessage =
          safeArray(
            state.messages[group.id]
          ).find(
            message =>
              message.id ===
              pendingReplyMessageId
          );

        if (!replyMessage) {
          return "";
        }

        return `
          <div class="reply-composer-preview">

            <div class="reply-composer-copy">

              <strong>
                Replying to
              </strong>

              ${
                (() => {
                  const imageUrl =
                    replyMessage.type === "media"
                      ? (
                          replyMessage.media?.find(item => item?.url)?.url ||
                          replyMessage.mediaUrl ||
                          ""
                        )
                      : "";

                  if (imageUrl) {
                    return `
                      <img
                        class="reply-image-thumb"
                        src="${esc(imageUrl)}"
                        alt="Replied image"
                      >
                      <span>${esc(replyMessage.text || "Photo")}</span>
                    `;
                  }

                  return `
                  <span>
                  ${esc(simpoGetReplyMessageLabel(replyMessage))}
                  </span>
                  `;
                })()
              }

            </div>

            <button
              type="button"
              class="reply-composer-close"
              data-action="cancel-reply"
              aria-label="Cancel reply"
            >
              ×
            </button>

          </div>
        `;

      })()
    : ""
}

      <form
        class="message-composer"
        id="messageForm"
      >


        <button
          type="button"
          class="composer-btn"
          data-action="attachment"
          aria-label="Attachment"
        >
          ＋
        </button>
        
        
        <textarea
        id="messageInput"
        data-group-id="${esc(group.id)}"
        rows="1"
        autocomplete="off"
        placeholder="Message ${esc(group.name)}"
        aria-label="Message"
        ></textarea>
        
        
        <button
          type="button"
          class="composer-btn"
          data-action="emoji"
          aria-label="Emoji"
          title="Emoji"
        >
          😊
        </button>


        <button
          type="button"
          class="composer-btn"
          data-action="voice-message"
          aria-label="Voice message"
        >
          🎙
        </button>


        <button
          type="submit"
          class="send-btn"
          aria-label="Send"
        >
          ➤
        </button>


      </form>
          `
      }

    </div>

  `;

  const refreshedMessageInput =
    document.querySelector("#messageInput");

  if (refreshedMessageInput) {
    refreshedMessageInput.value = savedMessageDraft;

    if (shouldRestoreMessageFocus) {
      refreshedMessageInput.focus({
        preventScroll: true
      });
    }
  }

  resetSimpoVoiceButtons();

  /* -------------------------------------------------------
     MESSAGE FORM
     ------------------------------------------------------- */

  const form =
    $("#messageForm");


  if (form) {

    form.addEventListener(
      "submit",
      event => {

        event.preventDefault();

        sendMessage();

      }
    );

  }

const messageInput =
   $("#messageInput");
   
if (messageInput) {

  messageInput.addEventListener(
    "keydown",
    event => {

      if (
        event.key === "Enter" &&
        !event.shiftKey
      ) {

        event.stopPropagation();

      }

    }
  );

}


/* -------------------------------------------------------
   SCROLL TO NEWEST MESSAGE
   ------------------------------------------------------- */

const scrollToNewestMessage =
  () => {

    const messageList =
      document.querySelector("#messages");

    if (!messageList) {
      return;
    }

    messageList.scrollTop =
      messageList.scrollHeight;

  };


if (autoScroll) {

  requestAnimationFrame(
    () => {

      scrollToNewestMessage();

      requestAnimationFrame(
        () => {

          scrollToNewestMessage();

          setTimeout(
            scrollToNewestMessage,
            100
          );

        }
      );

    }
  );

}

/* -------------------------------------------------------
   CHAT SCROLL-DOWN BUTTON
   ------------------------------------------------------- */

const scrollDownButton =
  $("#chatScrollDown");

/*
 * The messages panel is the actual scroll container.
 * Do not use document.scrollingElement here: the chat
 * has its own independently scrolling messages area.
 */
const scrollRoot =
  $("#messages");

const updateChatScrollButton =
  () => {

    if (!scrollDownButton || !scrollRoot) {
      return;
    }

    const distanceFromBottom =
      scrollRoot.scrollHeight -
      (
        scrollRoot.scrollTop +
        scrollRoot.clientHeight
      );

    scrollDownButton.classList.toggle(
      "visible",
      distanceFromBottom > 100
    );

  };


if (scrollDownButton && scrollRoot) {

  scrollDownButton.addEventListener(
    "click",
    () => {

      scrollRoot.scrollTo({
        top: scrollRoot.scrollHeight,
        behavior: "smooth"
      });

    }
  );

  scrollRoot.addEventListener(
    "scroll",
    updateChatScrollButton,
    {
      passive: true
    }
  );

}


requestAnimationFrame(
  updateChatScrollButton
);

     attachMessageLongPress();
   
     attachMediaImageViewer();
}


/* ---------------------------------------------------------
   FULL-SCREEN MESSAGE IMAGE VIEWER
   --------------------------------------------------------- */

function attachMediaImageViewer() {
  const messagesBox = document.querySelector("#messages");

  if (!messagesBox) return;

  messagesBox.querySelectorAll(".media-message-photo").forEach(button => {
    if (button.dataset.viewerBound === "true") return;
    button.dataset.viewerBound = "true";

    button.addEventListener("click", event => {
      event.stopPropagation();

      const messageBox = button.closest(".media-message");
      if (!messageBox) return;

      let urls = [];

      try {
        urls = JSON.parse(
          messageBox.querySelector(".media-message-grid")
            ?.dataset.photoUrls || "[]"
        );
      } catch {
        urls = [];
      }

      if (!Array.isArray(urls) || !urls.length) return;

      if (!urls.length) return;

      let currentIndex = Number(button.dataset.photoIndex || 0);
      currentIndex = Math.max(0, Math.min(currentIndex, urls.length - 1));

      const renderViewer = () => {
        modalRoot.innerHTML = `
          <div class="camera-preview-screen">
            <button
              type="button"
              class="camera-preview-close"
              id="messageImageViewerClose"
              aria-label="Close image"
            >×</button>

            ${
              urls.length > 1
                ? `
                  <button
                    type="button"
                    id="messageImageViewerPrev"
                    aria-label="Previous photo"
                    style="position:absolute;left:12px;top:50%;z-index:5"
                  >‹</button>
                  <button
                    type="button"
                    id="messageImageViewerNext"
                    aria-label="Next photo"
                    style="position:absolute;right:12px;top:50%;z-index:5"
                  >›</button>
                `
                : ""
            }

            <img
              class="camera-preview-image"
              src="${esc(urls[currentIndex])}"
              alt="Photo ${currentIndex + 1}"
              draggable="false"
            >

            ${
              urls.length > 1
                ? `<div class="message-image-counter">${currentIndex + 1} / ${urls.length}</div>`
                : ""
            }
          </div>
        `;

        document.querySelector("#messageImageViewerClose")
          ?.addEventListener("click", () => {
            modalRoot.innerHTML = "";
          });

        document.querySelector("#messageImageViewerPrev")
          ?.addEventListener("click", () => {
            currentIndex = (currentIndex - 1 + urls.length) % urls.length;
            renderViewer();
          });

        document.querySelector("#messageImageViewerNext")
          ?.addEventListener("click", () => {
            currentIndex = (currentIndex + 1) % urls.length;
            renderViewer();
          });
         
        const viewerScreen = modalRoot.querySelector(
          ".camera-preview-screen"
        );

        viewerScreen?.addEventListener("click", event => {
          if (urls.length < 2) return;

          // Let the close and arrow buttons handle their own clicks.
          if (event.target.closest("button")) return;

          const rect = viewerScreen.getBoundingClientRect();
          const edgeWidth = 40; // About 1 cm on many phone screens.
          const tapX = event.clientX - rect.left;

          if (tapX <= edgeWidth) {
            currentIndex =
              (currentIndex - 1 + urls.length) % urls.length;
            renderViewer();
          } else if (tapX >= rect.width - edgeWidth) {
            currentIndex = (currentIndex + 1) % urls.length;
            renderViewer();
          }
        });
      };

      renderViewer();
    });
  });
}


/* ---------------------------------------------------------
   USER AVATAR
   --------------------------------------------------------- */

function renderUserAvatar(
  user,
  className = "member-avatar"
) {

  if (!user) {
    return `
      <span
        class="${className}"
        style="--h:210"
      >
        ?
      </span>
    `;
  }

  const photo =
    user.avatarImage || "";

  const fallback =
    user.avatar ||
    user.name
      ?.charAt(0)
      ?.toUpperCase() ||
    "?";

  return `
    <span
      class="${className} ${photo ? "has-photo" : ""}"
      style="--h:${user.hue || 210}"
      aria-hidden="true"
    >
      ${
        photo
          ? `
            <img
              src="${esc(photo)}"
              alt="${esc(user.name || "Profile photo")}"
            >
          `
          : esc(fallback)
      }
    </span>
  `;
}


function simpoGetReplyMessageLabel(message) {
  if (!message) return "";

  if (message.type === "voice") {
    return "🎙 Voice message";
  }

  if (message.type === "media") {
    return message.text || "Photo";
  }

  const documentInfo = message.document || {};
  const mimeType = String(
    documentInfo.mime_type || ""
  ).toLowerCase();

  if (
    message.type === "audio-file" ||
    mimeType.startsWith("audio/")
  ) {
    return "🎵 " + (documentInfo.name || "Audio file");
  }

  if (message.type === "document") {
    return "📄 " + (documentInfo.name || "Document");
  }

  return message.text || "";
}


/* ---------------------------------------------------------
   MESSAGE
   --------------------------------------------------------- */

function renderMessage(
  message,
  group
) {

  const isManagedAnnouncementGroup =
    group.isOfficial === true ||
    group.isVerifiedBusiness === true ||
    group.is_official === true ||
    group.is_verified_business === true;

  const member =
    getMember(
      group,
      message.member
    );

  const own =
    message.member ===
    state.currentUser.id;

  const sender =
    own
      ? state.currentUser
      : (
          message.sender ||
          member || {
            name: "Member",
            avatar: "?",
            hue: 210
          }
        );


  const actionsVisible =
    activeMessageActionId ===
      message.id;

  return `

    <article
      class="
        message-row
        ${own ? "mine" : ""}
        ${actionsVisible ? "message-actions-open" : ""}
      "
      data-message-id="${esc(message.id)}"
    >

      ${renderUserAvatar(
        sender,
        "member-avatar message-avatar"
      )}


      <div class="message-content">

        ${
          actionsVisible
            ? `
              <div class="message-action message-action-reply">
                <button
                  type="button"
                  class="message-action-btn"
                  data-message-action="reply"
                  data-message-id="${esc(message.id)}"
                  aria-label="Reply to message"
                  title="Reply"
                >
                  ↥ Reply
                </button>
              </div>
            `
            : ""
        }


        <div class="message-author">

          ${esc(
            own
              ? "You"
              : sender.name
          )}

        </div>
        
        
        <div
        class="message-bubble"
        data-message-id="${esc(message.id)}"
        >
        
        ${
           message.replyTo
           ? (() => {
              
              const repliedMessage =
                 safeArray(
                    state.messages[group.id]
                 ).find(
                    item =>
                       item.id ===
                       message.replyTo
                 );
              
              if (!repliedMessage) {
                 return "";
              }
              

               const replyImageUrl =
                  repliedMessage.type === "media"
                    ? (
                        repliedMessage.media?.find(item => item?.url)?.url ||
                        repliedMessage.mediaUrl ||
                        ""
                      )
                    : "";

               return `
               <div class="message-reply-preview">
               
               <strong>
               Replying to
               </strong>
               
               ${
                  replyImageUrl
                    ? `
                      <img
                        class="reply-image-thumb"
                        src="${esc(replyImageUrl)}"
                        alt="Replied image"
                      >
                      <span>${esc(repliedMessage.text || "Photo")}</span>
                    `
                    : `
                    <span>
                      ${esc(simpoGetReplyMessageLabel(repliedMessage))}
                    </span>
                    `
               }
               
               </div>
               `;
           
           })()
           
           : ""
        }
        
        
${
  message.type === "voice"
    ? `
      <div
        class="voice-message simpo-audio-player"
        data-audio-player
        data-message-id="${esc(message.id)}"
      >

        ${
          message.mediaUrl
            ? `
              <audio
                class="simpo-audio-element"
                preload="metadata"
                playsinline
                src="${esc(message.mediaUrl)}"
              ></audio>

              <div class="simpo-audio-top">

                <span
                  class="simpo-audio-icon"
                  aria-label="Voice message"
                >🎙</span>

                <a
                  class="simpo-audio-download"
                  href="${esc(message.mediaUrl)}"
                  download="simpochat-voice-${esc(message.id)}"
                  aria-label="Download voice message"
                  title="Download audio"
                >⇩</a>

              </div>

              <div class="simpo-audio-controls">

                <span
                  class="simpo-audio-duration"
                  data-audio-duration
                >${formatAudioTime(message.durationSeconds || 0)}</span>

                <button
                  type="button"
                  class="simpo-audio-play"
                  data-audio-play
                  aria-label="Play voice message"
                >
                  <span data-audio-play-icon>▶</span>
                  <svg
                    class="simpo-audio-progress"
                    viewBox="0 0 100 100"
                    aria-hidden="true"
                  >
                    <circle
                      class="simpo-audio-progress-track"
                      cx="50"
                      cy="50"
                      r="45"
                    ></circle>
                    <circle
                      class="simpo-audio-progress-value"
                      cx="50"
                      cy="50"
                      r="45"
                      data-audio-progress
                    ></circle>
                  </svg>
                </button>

                <span
                  class="simpo-audio-elapsed"
                  data-audio-elapsed
                >0:00</span>

              </div>

              <div class="simpo-audio-divider"></div>

              <button
                type="button"
                class="simpo-audio-mute"
                data-audio-mute
                aria-label="Mute audio"
              >Mute</button>
            `
            : `
              <div class="simpo-audio-unavailable">
                Voice message unavailable
              </div>
            `
        }

      </div>
    `

   : message.type === "media"
   ? (() => {
       const photos = safeArray(message.media).filter(
         photo => photo && typeof photo.url === "string" && photo.url
       );

       return `
         <div class="media-message">
           <div
           class="media-message-grid"
           data-photo-urls="${esc(JSON.stringify(photos.map(photo => photo.url)))}"
           >
             ${
               photos.slice(0, 2).map((photo, index) => `
                 <button
                   type="button"
                   class="media-message-photo"
                   data-photo-index="${index}"
                   aria-label="View photo ${index + 1}"
                 >
                   <img
                     src="${esc(photo.url)}"
                     alt="Photo ${index + 1}"
                     draggable="false"
                   >
                 </button>
               `).join("")
             }

             ${
               photos.length > 2
                 ? `
                   <button
                     type="button"
                     class="media-message-photo media-message-more"
                     data-photo-index="2"
                     aria-label="View more photos"
                   >
                     <img
                       src="${esc(photos[2].url)}"
                       alt="More photos"
                       draggable="false"
                     >
                     <span>+${photos.length - 2}</span>
                   </button>
                 `
                 : ""
             }
           </div>

           ${
             message.text
               ? `<div class="media-message-text">${esc(message.text)}</div>`
               : ""
           }
         </div>
       `;
      })()

  : (message.type === "document" || message.type === "audio-file")
  ? (() => {

      const doc = message.document || {};

      const isAudioFile =
        message.type === "audio-file" ||
        String(doc.mime_type || "").toLowerCase().startsWith("audio/");

      const fileName =
        doc.name || (isAudioFile ? "Audio file" : "Document");

      const fileSize =
        Number(doc.size) || 0;

      return `
        <div style="
          display:flex;
          align-items:flex-start;
          gap:12px;
          padding:12px;
          border-radius:12px;
          background:rgba(128,128,128,0.12);
          max-width:320px;
        ">

          <div style="font-size:30px;flex-shrink:0;">
            ${isAudioFile ? "🎵" : "📄"}
          </div>

          <div style="min-width:0;flex:1;">

            <div style="
              font-weight:600;
              overflow-wrap:anywhere;
            ">
              ${esc(fileName)}
            </div>

            <div style="
              font-size:12px;
              opacity:0.7;
              margin-top:4px;
            ">
              ${simpoFormatDocumentSize(fileSize)}
            </div>

            ${
              message.pending
                ? `<div style="font-size:12px;margin-top:5px;">Uploading…</div>`

                : message.failed
                  ? `<div style="font-size:12px;margin-top:5px;">Upload failed</div>`

                  : doc.url
                    ? `
                      ${
                        isAudioFile
                          ? `
                            <audio
                              controls
                              preload="none"
                              style="
                                display:block;
                                width:100%;
                                max-width:240px;
                                margin-top:8px;
                              "
                              src="${esc(doc.url)}"
                            ></audio>
                          `
                          : ""
                      }

                      <a
                        href="${esc(doc.url)}"
                        download="${esc(fileName)}"
                        target="_blank"
                        rel="noopener noreferrer"
                        style="
                          display:inline-block;
                          margin-top:7px;
                          font-size:13px;
                          font-weight:600;
                        "
                      >
                        Download ${isAudioFile ? "audio" : "document"} ↓
                      </a>
                    `

                    : `<div style="font-size:12px;margin-top:5px;">
                        ${isAudioFile ? "Audio" : "Document"} unavailable
                      </div>`
            }

          </div>
        </div>
      `;

    })()
    
    
    : esc(message.text)
    }
        
        </div>


        <div class="message-time ${
          message.failed
            ? "message-time-failed"
            : message.pending
              ? "message-time-pending"
              : ""
        }">
          ${
            message.failed
              ? `<button
                   type="button"
                   class="message-failed-label"
                   data-retry-message="${esc(message.id)}"
                 >Not sent · Tap to resend</button>`
              : message.pending
                ? "Sending…"
                : formatTime(message.createdAt)
          }
        </div>

        ${
          isManagedAnnouncementGroup &&
          !message.pending &&
          !message.failed
            ? `
              <div
                class="announcement-message-actions"
                data-interaction-message="${esc(message.id)}">

                <button
                  type="button"
                  class="announcement-react-btn"
                  data-message-interaction="react"
                  data-message-id="${esc(message.id)}">
                  <span>♡</span>
                  React
                </button>

                <button
                  type="button"
                  class="announcement-comment-btn"
                  data-message-interaction="comment"
                  data-message-id="${esc(message.id)}">
                  <span>▢</span>
                  Comments
                </button>

              </div>
            `
            : ""
        }


        ${
           actionsVisible && own
           ? `
           <div class="message-action message-action-delete">
           <button
           type="button"
           class="message-action-btn"
           data-message-action="delete"
           data-message-id="${esc(message.id)}"
           aria-label="Delete message"
           title="Delete"
           >
           ↧ Delete
           </button>
           </div>
           `
           : ""
        }

      </div>

    </article>

  `;
}


/* ---------------------------------------------------------
   MESSAGE LONG PRESS
   --------------------------------------------------------- */

function attachMessageLongPress() {

  const messagesBox =
    document.querySelector("#messages");

  if (!messagesBox) {
    return;
  }


  messagesBox
    .querySelectorAll(
      ".message-row"
    )
    .forEach(row => {

      const messageId =
        row.dataset.messageId;

      if (!messageId) {
        return;
      }


      const startPress = event => {

        if (
          event.target.closest(
            "[data-message-action]"
          )
        ) {
          return;
        }


        clearTimeout(
          messageActionTimer
        );
         
         
         messageActionTimer =
            setTimeout(() => {
               
               
               activeMessageActionId =
                  messageId;


               if (state.screen === "temporary-chat") {

                  renderTemporaryChat(
                     state.selectedTemporaryChatId,
                     {
                        autoScroll: false,
                        skipLoad: true,
                        preserveScroll: true
                     }
                  );

               } else {

                  const scrollRoot =
                     document.querySelector("#messages") ||
                     document.scrollingElement ||
                     document.documentElement;

                  const previousScrollTop =
                     scrollRoot
                     ? scrollRoot.scrollTop
                     : 0;

                  renderGroupChat({
                     autoScroll: false
                  });

                  requestAnimationFrame(() => {

                     const currentScrollRoot =
                        document.querySelector("#messages") ||
                        document.scrollingElement ||
                        document.documentElement;

                     if (currentScrollRoot) {
                        currentScrollRoot.scrollTop =
                           previousScrollTop;
                     }

                  });

               }

            }, 550);
      
      };


      const cancelPress = () => {

        clearTimeout(
          messageActionTimer
        );

        messageActionTimer =
          null;

      };


      row.addEventListener(
        "touchstart",
        startPress,
        { passive: true }
      );

      row.addEventListener(
        "touchend",
        cancelPress
      );

      row.addEventListener(
        "touchcancel",
        cancelPress
      );

      row.addEventListener(
        "mousedown",
        startPress
      );

      row.addEventListener(
        "mouseup",
        cancelPress
      );

      row.addEventListener(
        "mouseleave",
        cancelPress
      );

    });


  messagesBox
    .querySelectorAll(
      "[data-message-action]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        event => {

          event.stopPropagation();

          const action =
            button.dataset.messageAction;

          const messageId =
            button.dataset.messageId;

          // Handle Reply in both group chats
          // and Temporary Chats.
          if (action === "reply") {
            pendingReplyMessageId = messageId;
            activeMessageActionId = null;
            messageActionTimer = null;

            if (state.screen === "temporary-chat") {
              renderTemporaryChat(
                state.selectedTemporaryChatId,
                {
                  autoScroll: false,
                  skipLoad: true,
                  preserveScroll: true
                }
              );
            } else {
              renderGroupChat({
                autoScroll: false
              });
            }

            return;
          }
           
           if (state.screen === "temporary-chat") {

              renderTemporaryChat(
                 state.selectedTemporaryChatId,
                 {
                    autoScroll: false,
                    preserveScroll: true
                 }
              );

           } else {

              const scrollRoot =
                 document.scrollingElement ||
                 document.documentElement;

              const previousScrollTop =
                 scrollRoot
                 ? scrollRoot.scrollTop
                 : 0;

              renderGroupChat({
                 autoScroll: false
              });

              requestAnimationFrame(() => {

                 const currentScrollRoot =
                    document.scrollingElement ||
                    document.documentElement;

                 if (currentScrollRoot) {
                    currentScrollRoot.scrollTop =
                       previousScrollTop;
                 }

              });

           }
           
           
          if (action === "delete") {
            (async () => {
               
              if (state.screen === "temporary-chat") {
                const conversationId =
                  state.selectedTemporaryChatId;

                const messages = safeArray(
                  state.messages[conversationId]
                );

                const messageIndex = messages.findIndex(
                  message => message.id === messageId
                );

                if (messageIndex === -1) return;

                const targetMessage = messages[messageIndex];

                // Unsent or failed messages can be deleted locally.
                if (targetMessage.failed || targetMessage.pending) {
                  messages.splice(messageIndex, 1);
                  state.messages[conversationId] = messages;
                } else {
                  try {
                    const data = await temporaryChatRequest(
                      "delete_temporary_message",
                      {
                        conversation_id: conversationId,
                        message_id: messageId
                      }
                    );

                    if (!data.deleted) {
                      throw new Error(
                        data.message || "Unable to delete this message."
                      );
                    }

                    messages.splice(messageIndex, 1);
                    state.messages[conversationId] = messages;

                  } catch (error) {
                    alert(
                      error.message ||
                      "Unable to delete this temporary message."
                    );
                    return;
                  }
                }

                if (pendingReplyMessageId === messageId) {
                  pendingReplyMessageId = null;
                }

                activeMessageActionId = null;
                messageActionTimer = null;

                saveState();

                 renderTemporaryChat(
                    conversationId,
                    {
                       autoScroll: false,
                       preserveScroll: true
                    }
                 );

                 return;
              }

              const group = getGroup(state.selectedGroup);

              if (!group) return;

              const messages = safeArray(state.messages[group.id]);
               const messageIndex = messages.findIndex(
                  message => message.id === messageId
               );
               
               if (messageIndex === -1) return;
               
               const targetMessage = messages[messageIndex];
               
               // Failed messages have not been saved on Supabase.
               // Delete them locally instead.
               if (targetMessage.failed) {
                  
                  // Clean up a failed photo's temporary files.
                  if (pendingPhotoUploads.has(messageId)) {
                     const photoUpload = pendingPhotoUploads.get(messageId);
                     
                     photoUpload.selectedItems.forEach(item => {
                        if (item.url && item.url.startsWith("blob:")) {
                           URL.revokeObjectURL(item.url);
                        }
                     });
                     
                     pendingPhotoUploads.delete(messageId);
                  }
                  
                  // Clean up a failed voice recording.
                  if (targetMessage.type === "voice") {
                     const audioKey =
                        targetMessage.localAudioKey || targetMessage.id;
                     
                     try {
                        await simpoDeleteOfflineAudio(audioKey);
                     } catch (error) {
                        console.warn(
                           "Unable to remove saved voice recording:",
                           error
                        );
                     }
                     
                     if (
                        targetMessage.mediaUrl &&
                        targetMessage.mediaUrl.startsWith("blob:")
                     ) {
                        URL.revokeObjectURL(targetMessage.mediaUrl);
                     }
                  }
                  
                  messages.splice(messageIndex, 1);
                  state.messages[group.id] = messages;
                  
                  if (pendingReplyMessageId === messageId) {
                     pendingReplyMessageId = null;
                  }
                  
                  activeMessageActionId = null;
                  messageActionTimer = null;
                  
                  saveState();
                  renderGroupChat({ autoScroll: false });
                  return;
               }
               
               const sessionToken =
                  localStorage.getItem(SESSION_TOKEN_KEY);
               
               if (!sessionToken) {
                  alert("Your SimpoChat session is not available. Please try again.");
                  return;
               }

              try {
                const response = await fetch(
                  SIMPOCHAT_ACCESS_URL,
                  {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      "Authorization": `Bearer ${sessionToken}`
                    },
                    body: JSON.stringify({
                      action: "delete_message",
                      group_id: group.id,
                      message_id: messageId
                    })
                  }
                );

                const data = await response.json();

                if (
                  !response.ok ||
                  !data.allowed ||
                  !data.deleted
                ) {
                  alert(
                    data.message ||
                    "The message could not be deleted. Please try again."
                  );
                  return;
                }

                const updatedMessages =
                  safeArray(state.messages[group.id]);

                const messageIndex = updatedMessages.findIndex(
                  message => message.id === messageId
                );

                if (messageIndex !== -1) {
                  updatedMessages.splice(messageIndex, 1);
                }

                state.messages[group.id] = updatedMessages;

                if (pendingReplyMessageId === messageId) {
                  pendingReplyMessageId = null;
                }

                activeMessageActionId = null;
                messageActionTimer = null;

                const scrollRoot =
                  document.querySelector("#messages") ||
                  document.scrollingElement ||
                  document.documentElement;

                const previousScrollTop =
                  scrollRoot ? scrollRoot.scrollTop : 0;

                saveState();

                renderGroupChat({ autoScroll: false });

                requestAnimationFrame(() => {
                  const currentScrollRoot =
                    document.querySelector("#messages") ||
                    document.scrollingElement ||
                    document.documentElement;

                  if (currentScrollRoot) {
                    currentScrollRoot.scrollTop = Math.min(
                      previousScrollTop,
                      currentScrollRoot.scrollHeight
                    );
                  }
                });
              } catch (error) {
                console.error(
                  "SimpoChat message deletion failed:",
                  error
                );

                alert(
                  "Unable to delete the message right now. Please try again."
                );
              }
            })();
          }

        }
      );

    });


// Retry locally saved failed text, voice, or photo messages.
  messagesBox
    .querySelectorAll("[data-retry-message]")
    .forEach(button => {
      button.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();

        if (button.disabled) return;

        const sessionToken =
          localStorage.getItem(SESSION_TOKEN_KEY);

        if (!sessionToken) return;

        const messageId = button.dataset.retryMessage;

        // Temporary Chat failed text-message retry
        if (state.screen === "temporary-chat") {
          const conversationId = state.selectedTemporaryChatId;
          const temporaryMessages = safeArray(state.messages[conversationId]);
          const temporaryMessage = temporaryMessages.find(
            item => item.id === messageId
          );

          if (
            !conversationId ||
            !temporaryMessage ||
            !temporaryMessage.failed
          ) return;

          if (temporaryMessage.type === "text") {
            button.disabled = true;
            button.textContent = "Sending…";

            temporaryMessage.pending = true;
            temporaryMessage.failed = false;

            saveState();
            renderTemporaryChat(conversationId);

            try {
              const response = await temporaryChatRequest(
                "send_temporary_message",
                {
                  conversation_id: conversationId,
                  body: temporaryMessage.text,
                  content_type: "text",
                  client_message_id: temporaryMessage.id,
                  reply_to: temporaryMessage.replyTo || null
                }
              );

              const saved = response.message;

              if (!saved || !saved.id) {
                throw new Error("Message was not confirmed by the server.");
              }

              const currentMessages = safeArray(
                state.messages[conversationId]
              );

              const index = currentMessages.findIndex(
                item => item.id === messageId
              );

              if (index !== -1) {
                currentMessages[index] = {
                  id: saved.id,
                  member: saved.sender_id || state.currentUser.id,
                  sender: state.currentUser,
                  text: saved.body || saved.text || temporaryMessage.text,
                  type: "text",
                  createdAt: saved.created_at || temporaryMessage.createdAt,
                  replyTo: saved.reply_to || temporaryMessage.replyTo || null,
                  pending: false,
                  failed: false
                };
              } else if (!currentMessages.some(item => item.id === saved.id)) {
                currentMessages.push({
                  id: saved.id,
                  member: saved.sender_id || state.currentUser.id,
                  sender: state.currentUser,
                  text: saved.body || saved.text || temporaryMessage.text,
                  type: "text",
                  createdAt: saved.created_at || new Date().toISOString(),
                  replyTo: saved.reply_to || temporaryMessage.replyTo || null,
                  pending: false,
                  failed: false
                });
              }

              state.messages[conversationId] = currentMessages;
              saveState();
              renderTemporaryChat(conversationId);
            } catch (error) {
              console.error("Temporary text retry failed:", error);

              const currentMessages = safeArray(state.messages[conversationId]);
              const failedMessage = currentMessages.find(
                item => item.id === messageId
              );

              if (failedMessage) {
                failedMessage.pending = false;
                failedMessage.failed = true;
              }

              state.messages[conversationId] = currentMessages;
              saveState();
              renderTemporaryChat(conversationId);
            }

            return;
          }
        }

        // Temporary Chat offline voice retry
        if (state.screen === "temporary-chat") {
          const conversationId = state.selectedTemporaryChatId;
          const temporaryMessages = safeArray(state.messages[conversationId]);

          const temporaryMessage = temporaryMessages.find(
            item => item.id === messageId
          );

          if (
            !conversationId ||
            !temporaryMessage ||
            !temporaryMessage.failed ||
            temporaryMessage.type !== "voice"
          ) return;

          button.disabled = true;
          button.textContent = "Sending…";

          temporaryMessage.pending = true;
          temporaryMessage.failed = false;

          saveState();
          renderTemporaryChat(conversationId);

          try {
            const audioBlob = await simpoGetOfflineAudio(
              temporaryMessage.localAudioKey || temporaryMessage.id
            );

            if (!audioBlob) {
              throw new Error(
                "Saved recording unavailable. Please record it again."
              );
            }

            const audioDataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();

              reader.onload = () => resolve(reader.result);

              reader.onerror = () => reject(
                new Error("Unable to prepare saved recording.")
              );

              reader.readAsDataURL(audioBlob);
            });

            const response = await temporaryChatRequest(
              "send_temporary_message",
              {
                conversation_id: conversationId,
                content_type: "audio",
                audio_data_url: audioDataUrl,
                duration_seconds:
                  temporaryMessage.durationSeconds || 0,
                client_message_id: temporaryMessage.id,
                reply_to: temporaryMessage.replyTo || null
              }
            );

            const saved = response.message;

            if (!saved || !saved.id) {
              throw new Error(
                "Voice message was not confirmed by the server."
              );
            }

            const currentMessages = safeArray(
              state.messages[conversationId]
            );

            const messageIndex = currentMessages.findIndex(
              item => item.id === messageId
            );

            const confirmedMessage = {
              id: saved.id,
              member: saved.sender_id || state.currentUser.id,
              sender: state.currentUser,
              text: saved.body || saved.text || "",
              type: "voice",
              mediaUrl: saved.media_url || temporaryMessage.mediaUrl,
              durationSeconds:
                saved.duration_seconds ||
                temporaryMessage.durationSeconds || 0,
              createdAt:
                saved.created_at || temporaryMessage.createdAt,
              replyTo:
                saved.reply_to || temporaryMessage.replyTo || null,
              pending: false,
              failed: false
            };

            if (messageIndex !== -1) {
              currentMessages[messageIndex] = confirmedMessage;
            } else if (
              !currentMessages.some(item => item.id === saved.id)
            ) {
              currentMessages.push(confirmedMessage);
            }

            currentMessages.sort(
              (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
            );

            state.messages[conversationId] = currentMessages;
            saveState();

            if (saved.media_url) {
              try {
                await simpoDeleteOfflineAudio(
                  temporaryMessage.localAudioKey ||
                  temporaryMessage.id
                );
              } catch (cleanupError) {
                console.warn(
                  "Unable to remove resent temporary audio:",
                  cleanupError
                );
              }

              if (
                temporaryMessage.mediaUrl &&
                temporaryMessage.mediaUrl.startsWith("blob:")
              ) {
                URL.revokeObjectURL(temporaryMessage.mediaUrl);
              }
            }

            renderTemporaryChat(conversationId);

          } catch (error) {
            console.error(
              "Temporary Chat voice retry failed:",
              error
            );

            const currentMessages = safeArray(
              state.messages[conversationId]
            );

            const failedMessage = currentMessages.find(
              item => item.id === messageId
            );

            if (failedMessage) {
              failedMessage.pending = false;
              failedMessage.failed = true;
            }

            state.messages[conversationId] = currentMessages;


            saveState();
            renderTemporaryChat(conversationId);

            return;
          }
        }

        // Existing normal group-chat retry system
        const group = getGroup(state.selectedGroup);

        if (!group) return;

        const messages = safeArray(state.messages[group.id]);

        const message = messages.find(
          item => item.id === messageId
        );
         
        const photoUpload = pendingPhotoUploads.get(messageId);
        const isPhoto = Boolean(photoUpload);
        const isVoice = message?.type === "voice";
        const isDocument = pendingDocumentUploads.has(messageId);
         
        if (
           !message ||
           !message.failed ||
           (!message.text && !isVoice && !isPhoto && !isDocument)
        ) {
           return;
        }

        button.disabled = true;
        button.textContent = "Sending…";

        try {
          let requestBody = {
            action: "send_message",
            group_id: group.id,
            client_message_id: message.id,
            reply_to: message.replyTo || null
          };

          if (isPhoto) {
            const uploadedUrls = [];

            for (const item of photoUpload.selectedItems) {
              if (!item.file) {
                throw new Error(
                  "A saved photo is no longer available. Please select it again."
                );
              }

              const file = await simpoPrepareImageFile(item.file);

              const prepared = await simpoChatPostRequest(
                "create_chat_photo_upload",
                {
                  group_id: photoUpload.groupId,
                  content_type: file.type,
                  file_size: file.size
                }
              );

              if (!prepared.signed_url || !prepared.public_url) {
                throw new Error(
                  "Supabase could not prepare the photo upload."
                );
              }

              const uploadResponse = await fetch(prepared.signed_url, {
                method: "PUT",
                headers: {
                  "Content-Type": file.type
                },
                body: file
              });

              if (!uploadResponse.ok) {
                throw new Error(
                  "Photo upload failed (" + uploadResponse.status + ")."
                );
              }

              uploadedUrls.push(prepared.public_url);
            }

            const saved = await simpoChatPostRequest("send_message", {
              group_id: photoUpload.groupId,
              client_message_id: message.id,
              content_type: "photos",
              text: photoUpload.text,
              media_url: uploadedUrls[0] || "",
              media_urls: uploadedUrls,
              reply_to: photoUpload.replyTo || null
            });

            const savedMessage = saved.message || saved.data || {};
            const currentMessages =
              safeArray(state.messages[group.id]);

            const messageIndex = currentMessages.findIndex(
              item => item.id === messageId
            );

            const confirmedPhotoMessage = {
              id: savedMessage.id || message.id,
              member: savedMessage.sender_id || state.currentUser.id,
              type: "media",
              media: uploadedUrls.map(url => ({
                type: "image",
                url
              })),
              text: savedMessage.text ?? photoUpload.text,
              createdAt: savedMessage.created_at || message.createdAt,
              read: true,
              replyTo:
                savedMessage.reply_to || photoUpload.replyTo || null,
              expiresAt: savedMessage.expires_at,
              pending: false,
              failed: false
            };

            if (messageIndex !== -1) {
              currentMessages[messageIndex] = confirmedPhotoMessage;
            } else if (
              !currentMessages.some(
                item => item.id === confirmedPhotoMessage.id
              )
            ) {
              currentMessages.push(confirmedPhotoMessage);
            }

            currentMessages.sort(
              (a, b) =>
                new Date(a.createdAt) - new Date(b.createdAt)
            );

            state.messages[group.id] = currentMessages;
            saveState();

            pendingPhotoUploads.delete(messageId);

            photoUpload.selectedItems.forEach(item => {
              if (item.url && item.url.startsWith("blob:")) {
                URL.revokeObjectURL(item.url);
              }
            });

            renderGroupChat();
             return;
          }

           if (isDocument) {
              message.pending = true;
              message.failed = false;

              saveState();
              renderGroupChat();

              await simpoUploadAndSendDocument(messageId);
              return;
           }

           let audioBlob = null;

          if (isVoice) {
            audioBlob = await simpoGetOfflineAudio(
              message.localAudioKey || message.id
            );

            if (!audioBlob) {
              throw new Error(
                "The saved recording could not be found on this device."
              );
            }

            const audioDataUrl = await new Promise(
              (resolve, reject) => {
                const reader = new FileReader();

                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(
                  new Error("Unable to prepare the saved recording.")
                );

                reader.readAsDataURL(audioBlob);
              }
            );

            requestBody.content_type = "audio";
            requestBody.audio_data_url = audioDataUrl;
            requestBody.duration_seconds =
              message.durationSeconds || 0;
          } else {
            requestBody.text = message.text;
          }

          const response = await fetch(SIMPOCHAT_ACCESS_URL, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${sessionToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(requestBody)
          });

          const data = await response.json();

          if (
            !response.ok ||
            !data.allowed ||
            !data.message
          ) {
            throw new Error(
              data.message || "Unable to resend message."
            );
          }

          const saved = data.message;
          const currentMessages =
            safeArray(state.messages[group.id]);

          const messageIndex = currentMessages.findIndex(
            item => item.id === messageId
          );

          if (isVoice) {
            const savedVoiceMessage = {
              id: saved.id,
              member: saved.sender_id,
              sender: state.currentUser,
              text: saved.text || "",
              type: "voice",
              mediaUrl: saved.media_url || message.mediaUrl,
              localAudioKey: saved.media_url
                ? null
                : (message.localAudioKey || message.id),
              durationSeconds:
                saved.duration_seconds || message.durationSeconds || 0,
              createdAt: saved.created_at || message.createdAt,
              read: true,
              replyTo: saved.reply_to || message.replyTo || null,
              expiresAt: saved.expires_at,
              failed: false,
              pending: false
            };

            if (messageIndex !== -1) {
              currentMessages[messageIndex] = savedVoiceMessage;
            } else if (
              !currentMessages.some(item => item.id === saved.id)
            ) {
              currentMessages.push(savedVoiceMessage);
            }

            if (saved.media_url) {
              try {
                await simpoDeleteOfflineAudio(
                  message.localAudioKey || message.id
                );
              } catch (cleanupError) {
                console.warn(
                  "Unable to remove the saved voice copy:",
                  cleanupError
                );
              }

              if (
                message.mediaUrl &&
                message.mediaUrl.startsWith("blob:")
              ) {
                URL.revokeObjectURL(message.mediaUrl);
              }
            }
          } else if (messageIndex !== -1) {
            currentMessages[messageIndex] = {
              id: saved.id,
              member: saved.sender_id,
              text: saved.text,
              createdAt: saved.created_at,
              read: true,
              replyTo: saved.reply_to || null,
              expiresAt: saved.expires_at
            };
          }

          currentMessages.sort(
            (a, b) =>
              new Date(a.createdAt) - new Date(b.createdAt)
          );

          state.messages[group.id] = currentMessages;
          saveState();
          renderGroupChat();

        } catch (error) {
          console.error(
            "SimpoChat retry failed:",
            error
          );

          const currentMessages =
            safeArray(state.messages[group.id]);

          const failedMessage = currentMessages.find(
            item => item.id === messageId
          );

          if (failedMessage) {
            failedMessage.pending = false;
            failedMessage.failed = true;
          }

          state.messages[group.id] = currentMessages;
          saveState();
          renderGroupChat();
        }
      });
    });

}


/* ---------------------------------------------------------
   SEND MESSAGE
   --------------------------------------------------------- */

async function sendMessage() {
   
if (state.screen === "temporary-chat") {
  return sendTemporaryChatText();
}
   
   const input = $("#messageInput");

  const group = getGroup(state.selectedGroup);
  const sessionToken = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!input || !group || !sessionToken) return;

  const text = input.value.trim();
  if (!text) return;

  const replyTo = pendingReplyMessageId || null;

  const pendingId = uid("pending-message");

  if (!state.messages[group.id]) {
    state.messages[group.id] = [];
  }

  state.messages[group.id].push({
    id: pendingId,
    member: state.currentUser.id,
    text,
    createdAt: now(),
    read: true,
    replyTo,
    pending: true
  });

  input.value = "";
  pendingReplyMessageId = null;
  activeMessageActionId = null;

saveState();

if (
  state.screen === "group-chat" &&
  state.selectedGroup === group.id
) {
  const messagesBox =
    document.querySelector("#messages");

  if (messagesBox) {
    messagesBox.querySelector(".chat-empty")?.remove();

    const optimisticMessage =
      state.messages[group.id].find(
        message => message.id === pendingId
      );

    if (optimisticMessage) {
      messagesBox.insertAdjacentHTML(
        "beforeend",
        renderMessage(optimisticMessage, group)
      );
    }

    messagesBox.scrollTop =
      messagesBox.scrollHeight;
  }

  document.querySelector(
    ".reply-composer-preview"
  )?.remove();

    input.blur();
}

  try {
    const response = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "send_message",
        group_id: group.id,
        client_message_id: pendingId,
        text,
        reply_to: replyTo
      })
    });

    const data = await response.json();

    if (!response.ok || !data.allowed || !data.message) {
      throw new Error(data.message || "Unable to send message.");
    }

    const messages = state.messages[group.id] || [];
    const pendingIndex = messages.findIndex(
      message => message.id === pendingId
    );

    const savedMessage = {
      id: data.message.id,
      clientMessageId: pendingId,
      member: data.message.sender_id,
      text: data.message.text,
      createdAt: data.message.created_at,
      read: true,
      replyTo: data.message.reply_to || null,
      expiresAt: data.message.expires_at
    };

    if (pendingIndex >= 0) {
      messages[pendingIndex] = savedMessage;
    } else if (
      !messages.some(message =>
        message.id === savedMessage.id ||
        message.clientMessageId === pendingId
      )
    ) {
      // Background refresh may have already received
      // this message. Do not insert it a second time.
      messages.push(savedMessage);
    }

saveState();

const messageRow = Array.from(
  document.querySelectorAll(
    "#messages .message-row"
  )
).find(
  row => row.dataset.messageId === pendingId
);

if (messageRow) {
  messageRow.dataset.messageId = savedMessage.id;

  messageRow.querySelectorAll(
    "[data-message-id]"
  ).forEach(element => {
    element.dataset.messageId = savedMessage.id;
  });

  const messageTime =
    messageRow.querySelector(".message-time");

  if (messageTime) {
    messageTime.classList.remove(
      "message-time-pending",
      "message-time-failed"
    );

    messageTime.textContent =
      formatTime(savedMessage.createdAt);
  }
}

  } catch (error) {
    console.error("SimpoChat sendMessage error:", error);

    const messages = state.messages[group.id] || [];
    const failedMessage = messages.find(
      message => message.id === pendingId
    );

    if (failedMessage) {
      failedMessage.pending = false;
      failedMessage.failed = true;
    }

saveState();

const messageRow = Array.from(
  document.querySelectorAll(
    "#messages .message-row"
  )
).find(
  row => row.dataset.messageId === pendingId
);

if (messageRow) {
  const messageTime =
    messageRow.querySelector(".message-time");

  if (messageTime) {
    messageTime.classList.remove(
      "message-time-pending"
    );

    messageTime.classList.add(
      "message-time-failed"
    );

    messageTime.innerHTML = `
      <button
        type="button"
        class="message-failed-label"
        data-retry-message="${pendingId}"
      >Not sent · Tap to resend</button>
    `;
  }
}

  }
}

async function sendTemporaryChatText() {

  const conversationId =
    state.selectedTemporaryChatId;

  const input =
    document.querySelector("#messageInput");

  const text = input?.value.trim();

  if (!conversationId || !text) return;

  const pendingId = uid("temporary-message");

  const replyTo = pendingReplyMessageId || null;

  if (!state.messages[conversationId]) {
    state.messages[conversationId] = [];
  }

  state.messages[conversationId].push({

    id: pendingId,
    member: state.currentUser.id,
    sender: state.currentUser,
    text,
    type: "text",
    createdAt: new Date().toISOString(),
    replyTo,
    pending: true

  });

  input.value = "";
  input.blur();

  pendingReplyMessageId = null;
  activeMessageActionId = null;

  saveState();

renderTemporaryChat(conversationId, {
  autoScroll: true,
  skipLoad: true
});

scrollTemporaryChatToLatest(conversationId);

  try {

    const data = await temporaryChatRequest(
      "send_temporary_message",
      {
        conversation_id: conversationId,
        body: text,
        content_type: "text",
        client_message_id: pendingId,
        reply_to: replyTo
      }
    );

    const messages =
      safeArray(state.messages[conversationId]);

    const saved = data.message;

    const confirmed = {
      id: saved.id,
      clientMessageId: saved.client_message_id || pendingId,
      member: saved.sender_id,
      sender: state.currentUser,
      text: saved.body || saved.text || text,
      type: "text",
      createdAt: saved.created_at,
      replyTo: saved.reply_to || null,
      pending: false
    };

    const index = messages.findIndex(message =>
      message.id === pendingId ||
      message.clientMessageId === pendingId ||
      message.id === saved.id
    );

    if (index >= 0) {
      messages[index] = confirmed;
    } else {
      messages.push(confirmed);
    }

    state.messages[conversationId] = messages;

    saveState();


if (
  state.screen === "temporary-chat" &&
  state.selectedTemporaryChatId === conversationId
) {
  renderTemporaryChat(conversationId, {
    autoScroll: true,
    skipLoad: true
  });

  scrollTemporaryChatToLatest(conversationId);
}


  } catch (error) {

    console.error("Temporary message error:", error);

    const messages =
      safeArray(state.messages[conversationId]);

    const failed = messages.find(
      message => message.id === pendingId
    );

    if (failed) {
      failed.pending = false;
      failed.failed = true;
    }

    saveState();

    alert(error.message || "Unable to send message.");

    renderTemporaryChat(conversationId);
  }

}

const temporaryTextRetryLocks = new Set();

async function simpoRetryFailedTemporaryChatTexts(
  conversationId = null
) {
  if (!navigator.onLine) return;

  const conversationIds = conversationId
    ? [conversationId]
    : Object.keys(state.messages || {});

  for (const chatId of conversationIds) {
    if (!navigator.onLine) break;

    const messages = safeArray(state.messages[chatId]);

    const failedMessages = messages.filter(message =>
      (message.type === "text" || message.type === "voice") &&
      message.failed === true &&
      message.id &&
      (message.type === "voice" || message.text)
    );

    for (const localMessage of failedMessages) {
      if (!navigator.onLine) break;

      const lockKey = `${chatId}:${localMessage.id}`;

      if (temporaryTextRetryLocks.has(lockKey)) continue;

      temporaryTextRetryLocks.add(lockKey);

      localMessage.pending = true;
      localMessage.failed = false;

      saveState();

      try {
        let payload;

        if (localMessage.type === "voice") {
          const audioBlob = await simpoGetOfflineAudio(
            localMessage.localAudioKey || localMessage.id
          );

          if (!audioBlob) {
            throw new Error("Saved voice recording unavailable.");
          }

          const audioDataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(
              new Error("Unable to prepare voice recording.")
            );
            reader.readAsDataURL(audioBlob);
          });

          payload = {
            conversation_id: chatId,
            content_type: "audio",
            audio_data_url: audioDataUrl,
            duration_seconds: localMessage.durationSeconds || 0,
            client_message_id: localMessage.id,
            reply_to: localMessage.replyTo || null
          };

        } else {
          payload = {
            conversation_id: chatId,
            body: localMessage.text,
            content_type: "text",
            client_message_id: localMessage.id,
            reply_to: localMessage.replyTo || null
          };
        }

        const data = await temporaryChatRequest(
          "send_temporary_message",
          payload
        );

        const saved = data.message;

        if (!saved || !saved.id) {
          throw new Error("Message delivery not confirmed.");
        }

        const currentMessages = safeArray(state.messages[chatId]);

        const index = currentMessages.findIndex(
          message => message.id === localMessage.id
        );

        const confirmed = {
          id: saved.id,
          member: saved.sender_id || state.currentUser.id,
          sender: state.currentUser,
          text: localMessage.type === "voice"
            ? (saved.body || saved.text || "")
            : (saved.body || saved.text || localMessage.text),
          type: localMessage.type,
          ...(localMessage.type === "voice" ? {
            mediaUrl: saved.media_url || localMessage.mediaUrl || "",
            durationSeconds: saved.duration_seconds ||
              localMessage.durationSeconds || 0
          } : {}),
          createdAt: saved.created_at || localMessage.createdAt,
          replyTo: saved.reply_to || localMessage.replyTo || null,
          pending: false,
          failed: false
        };

        if (index !== -1) {
          currentMessages[index] = confirmed;
        } else if (!currentMessages.some(
          message => message.id === saved.id
        )) {
          currentMessages.push(confirmed);
        }

        currentMessages.sort(
          (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
        );

        state.messages[chatId] = currentMessages;
        saveState();

        if (localMessage.type === "voice" && saved.media_url) {
          await simpoDeleteOfflineAudio(
            localMessage.localAudioKey || localMessage.id
          ).catch(error => {
            console.warn("Audio cleanup failed:", error);
          });

          if (localMessage.mediaUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(localMessage.mediaUrl);
          }
        }

      } catch (error) {
        console.warn("Automatic Temporary Chat retry failed:", error);

        const currentMessages = safeArray(state.messages[chatId]);

        const failed = currentMessages.find(
          message => message.id === localMessage.id
        );

        if (failed) {
          failed.pending = false;
          failed.failed = true;
        }

        state.messages[chatId] = currentMessages;
        saveState();

      } finally {
        temporaryTextRetryLocks.delete(lockKey);

        if (
          state.screen === "temporary-chat" &&
          state.selectedTemporaryChatId === chatId
        ) {
          renderTemporaryChat(chatId);
        }
      }
    }
  }
}


async function createTemporaryVoiceMessage() {
   
  const conversationId = state.selectedTemporaryChatId;
  const sessionToken = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!conversationId || !sessionToken) {
    alert("Please open a temporary chat and make sure you are signed in.");
    return;
  }

  // Tap the microphone again to stop and send.
  if (
    simpoActiveVoiceSession?.recorder &&
    simpoActiveVoiceSession.recorder.state === "recording"
  ) {
    simpoActiveVoiceSession.recorder.stop();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined") {
    alert("Audio recording is not supported in this browser. Please try Chrome.");
    return;
  }

  if (simpoVoiceStarting) {
    return;
  }

  simpoVoiceStarting = true;

  let stream;

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    simpoVoiceStarting = false;

    // Do not start recording if the user has left this chat.
    if (
      state.screen !== "temporary-chat" ||
      state.selectedTemporaryChatId !== conversationId
    ) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    const mimeOptions = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus"
    ];

    let mimeType = "";
    for (const candidate of mimeOptions) {
      if (MediaRecorder.isTypeSupported(candidate)) {
        mimeType = candidate;
        break;
      }
    }

    const voiceSession = {
      recorder: mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream),
      chunks: [],
      startedAt: Date.now(),
      cancelled: false,
      stream,
      conversationId,
      replyTo: pendingReplyMessageId || null
    };

    simpoActiveVoiceSession = voiceSession;

    simpoVoiceRecorder = voiceSession.recorder;
    simpoVoiceChunks = voiceSession.chunks;
    simpoVoiceStartedAt = voiceSession.startedAt;
    simpoVoiceCancelled = false;
    simpoVoiceRecording = true;

    const voiceButton = document.querySelector(
      '.composer-btn[data-action="voice-message"]'
    );

    if (voiceButton) {
      voiceButton.classList.add("is-recording");
      voiceButton.textContent = "🔴";
      voiceButton.setAttribute("aria-label", "Stop and send voice message");
    }

    voiceSession.recorder.ondataavailable = event => {
      if (event.data?.size > 0) {
        voiceSession.chunks.push(event.data);
      }
    };

    voiceSession.recorder.onerror = () => {
      voiceSession.stream.getTracks().forEach(track => track.stop());

      if (simpoActiveVoiceSession === voiceSession) {
        simpoActiveVoiceSession = null;
        simpoVoiceRecording = false;
        simpoVoiceChunks = [];
        simpoVoiceRecorder = null;
        simpoVoiceCancelled = false;
        simpoVoiceProcessing = false;
        resetSimpoVoiceButtons();
      }

      alert("Recording failed. Please try again.");
    };

    voiceSession.recorder.onstop = async () => {
      simpoVoiceProcessing = true;

      const recordedChunks = [...voiceSession.chunks];
      const recordedStartedAt = voiceSession.startedAt;
      const recordedMimeType =
        voiceSession.recorder?.mimeType || "audio/webm";

      voiceSession.stream.getTracks().forEach(track => track.stop());

      if (simpoActiveVoiceSession === voiceSession) {
        simpoActiveVoiceSession = null;
        simpoVoiceRecording = false;
        simpoVoiceChunks = [];
        simpoVoiceRecorder = null;
        simpoVoiceCancelled = false;
        resetSimpoVoiceButtons();
      }

      if (voiceSession.cancelled) {
        simpoVoiceProcessing = false;
        return;
      }

      const durationSeconds = Math.round(
        (Date.now() - recordedStartedAt) / 1000
      );

      if (!recordedChunks.length) {
        alert("No audio was recorded. Please try again.");
         simpoVoiceProcessing = false;
        return;
      }

      if (durationSeconds > 180) {
        alert("Voice messages can be up to 3 minutes long.");
         simpoVoiceProcessing = false;
        return;
      }
   
   const audioBlob = new Blob(recordedChunks, {
      type: recordedMimeType
   });

      if (audioBlob.size > 10 * 1024 * 1024) {
        alert("This recording is too large. Please record a shorter message.");
         simpoVoiceProcessing = false;
        return;
      }

      const pendingId = uid("temporary-voice-pending");
      const localAudioUrl = URL.createObjectURL(audioBlob);
      const replyTo = voiceSession.replyTo;

      // Save recording locally for offline retry.
      try {
        await simpoSaveOfflineAudio(pendingId, audioBlob);
      } catch (storageError) {
        console.error("Temporary audio storage failed:", storageError);
        alert("Unable to save this recording for retry.");
        URL.revokeObjectURL(localAudioUrl);
         simpoVoiceProcessing = false;
        return;
      }

      const localMessage = {
        id: pendingId,
        member: state.currentUser.id,
        sender: state.currentUser,
        text: "",
        type: "voice",
        mediaUrl: localAudioUrl,
        localAudioKey: pendingId,
        durationSeconds,
        createdAt: new Date().toISOString(),
        replyTo,
        pending: true,
        failed: false
      };

      if (!state.messages[conversationId]) {
        state.messages[conversationId] = [];
      }

      state.messages[conversationId].push(localMessage);
      pendingReplyMessageId = null;
      activeMessageActionId = null;

      saveState();
       
       if (
          state.screen === "temporary-chat" &&
          state.selectedTemporaryChatId === conversationId &&
          !simpoActiveVoiceSession
       ) {
          renderTemporaryChat(conversationId);
       }

      try {
        const audioDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();

          reader.onload = () => resolve(reader.result);
          reader.onerror = () =>
            reject(new Error("Unable to prepare the audio recording."));

          reader.readAsDataURL(audioBlob);
        });

        const data = await temporaryChatRequest(
          "send_temporary_message",
          {
            conversation_id: conversationId,
            content_type: "audio",
            audio_data_url: audioDataUrl,
            duration_seconds: durationSeconds,
            client_message_id: pendingId,
            reply_to: replyTo
          }
        );

        const saved = data.message;

        if (!saved) {
          throw new Error("The voice message was not saved.");
        }

const messages = safeArray(state.messages[conversationId]);

const confirmed = {
  id: saved.id,
  clientMessageId: saved.client_message_id || pendingId,
  member: saved.sender_id,
  sender: state.currentUser,
  text: "",
  type: "voice",
  mediaUrl: saved.media_url || localAudioUrl,
  durationSeconds: saved.duration_seconds || durationSeconds,
  createdAt: saved.created_at || localMessage.createdAt,
  replyTo: saved.reply_to || replyTo,
  pending: false,
  failed: false
};

const index = messages.findIndex(message =>
  message.id === pendingId ||
  message.clientMessageId === pendingId ||
  message.id === saved.id
);

if (index !== -1) {
  messages[index] = confirmed;
} else {
  messages.push(confirmed);
}

        state.messages[conversationId] = messages;

        saveState();

        // Release the temporary local URL independently
        // of the currently active recording or screen.
        if (saved.media_url) {
          URL.revokeObjectURL(localAudioUrl);
        }

        // Refresh only when this conversation is visible
        // and no newer recording session is active.
        if (
          state.screen === "temporary-chat" &&
          state.selectedTemporaryChatId === conversationId &&
          !simpoActiveVoiceSession
        ) {
          renderTemporaryChat(conversationId);
        }

      } catch (error) {
        console.error("Temporary voice message error:", error);

        const messages = safeArray(state.messages[conversationId]);

        const failed = messages.find(
          message => message.id === pendingId
        );

        if (failed) {
          failed.pending = false;
          failed.failed = true;
          failed.mediaUrl = localAudioUrl;
        }

        saveState();

        if (
          state.screen === "temporary-chat" &&
          state.selectedTemporaryChatId === conversationId &&
          !simpoActiveVoiceSession
        ) {
          renderTemporaryChat(conversationId);
        }

      } finally {
        simpoVoiceProcessing = false;
      }
    };

    voiceSession.recorder.start();
    showSimpoVoiceFirstTip();

  } catch (error) {
    simpoVoiceStarting = false;

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }

    simpoVoiceRecording = false;
    resetSimpoVoiceButtons();

    console.error("Temporary chat microphone error:", error);
    alert("Could not access your microphone. Please allow microphone permission and try again.");
  }
}


/* ---------------------------------------------------------
   SEND CAMERA MEDIA MESSAGE
   --------------------------------------------------------- */

/* FAST IMAGE PREPARATION */
async function simpoPrepareImageFile(
  file,
  maxDimension = 1440,
  quality = 0.76
) {
  if (!file || !file.type.startsWith("image/")) return file;

  // Preserve animations and formats that should not be flattened.
  if (["image/gif", "image/svg+xml"].includes(file.type)) {
    return file;
  }

  try {
    if (typeof createImageBitmap !== "function") return file;

    const bitmap = await createImageBitmap(file);
    const largestSide = Math.max(bitmap.width, bitmap.height);

    if (largestSide <= maxDimension && file.size <= 300 * 1024) {
      bitmap.close?.();
      return file;
    }

    const scale = Math.min(1, maxDimension / largestSide);
    const canvas = document.createElement("canvas");

    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));

    const context = canvas.getContext("2d", { alpha: false });

    if (!context) {
      bitmap.close?.();
      return file;
    }

    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();

    const blob = await new Promise(resolve =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );

    if (!blob || blob.size >= file.size) return file;

    const name = (file.name || "image").replace(/\.[^.]+$/, "");

    return new File([blob], name + ".jpg", {
      type: "image/jpeg",
      lastModified: Date.now()
    });
  } catch (error) {
    console.warn("Image compression skipped:", error);
    return file;
  }
}

async function sendCameraMediaMessage() {
  const group = getGroup(state.selectedGroup);

  if (!group || !cameraMediaItems.length) return;

  const textInput = document.querySelector("#cameraGalleryText");
  const text = textInput ? textInput.value.trim() : "";
  const groupId = group.id;
  const pendingId = uid("photo-pending");

  // Keep the original files available while they upload.
  const selectedItems = cameraMediaItems.slice();
  const localPhotos = selectedItems.map(item => ({
    type: "image",
    url: item.url
  }));

  const localMessage = {
    id: pendingId,
    member: state.currentUser.id,
    type: "media",
    media: localPhotos,
    text,
    createdAt: new Date().toISOString(),
    read: true,
    replyTo: pendingReplyMessageId || null,
    pending: true,
    failed: false
  };
   
  // Keep the original photo files available if sending fails.
  pendingPhotoUploads.set(pendingId, {
    groupId,
    selectedItems,
    text,
    replyTo: localMessage.replyTo
  });

  if (!state.messages[groupId]) {
    state.messages[groupId] = [];
  }

  // 1. Show the photos in chat immediately.
  state.messages[groupId].push(localMessage);
  state.messages[groupId].sort(
    (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
  );

  pendingReplyMessageId = null;
  activeMessageActionId = null;

  // 2. Close the camera without waiting for uploads.
  if (textInput) textInput.value = "";

  const textWrap = document.querySelector("#cameraGalleryTextWrap");
  if (textWrap) textWrap.hidden = true;

  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach(track => track.stop());
    activeCameraStream = null;
  }

  cameraMediaItems = [];
  modalRoot.innerHTML = "";

  saveState();
  renderGroupChat();

  // 3. Upload and save in the background.
  try {
    const uploadedUrls = await Promise.all(
      selectedItems.map(async item => {
        if (!item.file) {
          throw new Error(
            "A selected photo could not be read. Please select it again."
          );
        }

        const file = await simpoPrepareImageFile(item.file);

        const prepared = await simpoChatPostRequest(
          "create_chat_photo_upload",
          {
            group_id: groupId,
            content_type: file.type,
            file_size: file.size
          }
        );

        if (!prepared.signed_url || !prepared.public_url) {
          throw new Error(
            "Supabase could not prepare the photo upload."
          );
        }

        const response = await fetch(prepared.signed_url, {
          method: "PUT",
          headers: {
            "Content-Type": file.type
          },
          body: file
        });

        if (!response.ok) {
          throw new Error(
            "Photo upload failed (" + response.status + ")."
          );
        }

        return prepared.public_url;
      })
    );

    const saved = await simpoChatPostRequest("send_message", {
      group_id: groupId,
      client_message_id: pendingId,
      content_type: "photos",
      text,
      media_url: uploadedUrls[0] || "",
      media_urls: uploadedUrls,
      reply_to: localMessage.replyTo
    });

    const savedMessage = saved.message || saved.data || {};
    const messages = safeArray(state.messages[groupId]);
    const localIndex = messages.findIndex(
      message => message.id === pendingId
    );

    const confirmedMessage = {
      id: savedMessage.id || pendingId,
      member: savedMessage.sender_id || state.currentUser.id,
      type: "media",
      media: uploadedUrls.map(url => ({
        type: "image",
        url
      })),
      text: savedMessage.text ?? text,
      createdAt: savedMessage.created_at || localMessage.createdAt,
      read: true,
      replyTo: savedMessage.reply_to || localMessage.replyTo || null,
      expiresAt: savedMessage.expires_at,
      pending: false,
      failed: false
    };

    // Replace the temporary message; don't add a second copy.
    if (localIndex !== -1) {
      messages[localIndex] = confirmedMessage;
    } else if (
      !messages.some(message => message.id === confirmedMessage.id)
    ) {
      messages.push(confirmedMessage);
    }

    state.messages[groupId] = messages;
    saveState();

    pendingPhotoUploads.delete(pendingId);

    // Release temporary image URLs after the server confirms.
    selectedItems.forEach(item => {
      if (item.url && item.url.startsWith("blob:")) {
        URL.revokeObjectURL(item.url);
      }
    });

    if (state.selectedGroup === groupId) {
      renderGroupChat();
    }

  } catch (error) {
    console.error("SimpoChat photo send error:", error);

    const messages = safeArray(state.messages[groupId]);
    const failedMessage = messages.find(
      message => message.id === pendingId
    );

    if (failedMessage) {
      failedMessage.pending = false;
      failedMessage.failed = true;
    }

    state.messages[groupId] = messages;
    saveState();

    if (state.selectedGroup === groupId) {
      renderGroupChat();
    }
  }
}


/* ---------------------------------------------------------
   VOICE MESSAGE
   --------------------------------------------------------- */

/* ---------------------------------------------------------
   SIMPOCHAT — VOICE MESSAGE RECORDING
   Tap microphone to start.
   Tap again to stop and send.
   --------------------------------------------------------- */

let simpoVoiceRecorder = null;
let simpoVoiceChunks = [];
let simpoVoiceStartedAt = 0;
let simpoVoiceRecording = false;
let simpoVoiceProcessing = false;
let simpoVoiceCancelled = false;

// Independent voice recording sessions
let simpoActiveVoiceSession = null;
let simpoVoiceStarting = false;

function resetSimpoVoiceButtons() {

  // Never let an older recording or upload reset a newer recording.
  const activeSession = simpoActiveVoiceSession;

  if (
    activeSession &&
    (
      simpoVoiceRecording === true ||
      activeSession.recorder?.state === "recording"
    )
  ) {
    const activeVoiceButton = document.querySelector(
      '.composer-btn[data-action="voice-message"]'
    );

    if (activeVoiceButton) {
      activeVoiceButton.classList.add("is-recording");
      activeVoiceButton.textContent = "🔴";
      activeVoiceButton.setAttribute(
        "aria-label",
        "Stop and send voice message"
      );
    }
     
    const activeAttachmentButton = document.querySelector(
      '.composer-btn[data-action="cancel-voice-recording"], .composer-btn[data-action="attachment"]'
    );

    if (activeAttachmentButton) {
      activeAttachmentButton.dataset.action = "cancel-voice-recording";
      activeAttachmentButton.textContent = "×";
      activeAttachmentButton.setAttribute(
        "aria-label",
        "Cancel voice recording"
      );
    }
    return;
  }

  const voiceButton = document.querySelector(
    '.composer-btn[data-action="voice-message"]'
  );

  if (voiceButton) {
    voiceButton.classList.remove("is-recording");
    voiceButton.textContent = "🎙";
    voiceButton.setAttribute("aria-label", "Voice message");
  }

  const attachmentButton = document.querySelector(
    '.composer-btn[data-action="cancel-voice-recording"], .composer-btn[data-action="attachment"]'
  );

  if (attachmentButton) {
    attachmentButton.dataset.action = "attachment";
    attachmentButton.textContent = "＋";
    attachmentButton.setAttribute("aria-label", "Attachment");
  }
}

function cancelVoiceMessageRecording() {
  const session = simpoActiveVoiceSession;

  if (!session) {
    return;
  }

  if (
    !session.recorder ||
    session.recorder.state === "inactive"
  ) {
    return;
  }

  // Cancel only this recording session.
  session.cancelled = true;
  session.chunks.length = 0;

  // Reset controls only if this is still the active recording.
  if (simpoActiveVoiceSession === session) {
    simpoActiveVoiceSession = null;
    simpoVoiceRecording = false;
    simpoVoiceCancelled = false;
    simpoVoiceChunks = [];
    simpoVoiceRecorder = null;
    resetSimpoVoiceButtons();
  }

  // Stop the microphone and discard this recording.
  session.recorder.stop();

  if (session.stream) {
    session.stream.getTracks().forEach(track => track.stop());
  }
}

function showSimpoVoiceFirstTip() {
  const tipKey = "simpo-voice-recording-tip-seen-v1";

  if (localStorage.getItem(tipKey) === "1") {
    return;
  }

  localStorage.setItem(tipKey, "1");

  const existingTip = document.getElementById(
    "simpoVoiceFirstTip"
  );

  if (existingTip) {
    existingTip.remove();
  }

  const tip = document.createElement("div");

  tip.id = "simpoVoiceFirstTip";
  tip.className = "simpo-voice-first-tip";
  tip.setAttribute("role", "status");

  tip.innerHTML = `
    <div class="simpo-voice-first-tip-copy">
      <strong>Recording started</strong>
      <span>Tap the microphone again to send.</span>
    </div>

    <button
      type="button"
      class="simpo-voice-first-tip-close"
      aria-label="Dismiss notice"
    >×</button>
  `;

  document.body.appendChild(tip);

  tip.querySelector("button").addEventListener(
    "click",
    () => tip.remove()
  );
}

async function createVoiceMessage() {
   
  const group = getGroup(state.selectedGroup);
  const sessionToken = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!group || !sessionToken) {
    alert("Please open a group and make sure you are signed in.");
    return;
  }

  // Second tap stops the active recording session.
  if (
    simpoActiveVoiceSession?.recorder &&
    simpoActiveVoiceSession.recorder.state === "recording"
  ) {
    simpoActiveVoiceSession.recorder.stop();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert("Audio recording is not supported here. Open SimpoChat in Chrome and try again.");
    return;
  }

  if (typeof MediaRecorder === "undefined") {
    alert("Your browser does not support audio recording.");
    return;
  }
   
  if (simpoVoiceStarting) {
    return;
  }

  simpoVoiceStarting = true;
  let stream;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: true
    });

    simpoVoiceStarting = false;

    // Do not start recording if the user has left this group.
    if (
      state.screen !== "group-chat" ||
      state.selectedGroup !== group.id
    ) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
     
    const mimeOptions = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus"
    ];

    let mimeType = "";

    for (const candidate of mimeOptions) {
      if (MediaRecorder.isTypeSupported(candidate)) {
        mimeType = candidate;
        break;
      }
    }

    const voiceSession = {
      recorder: mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream),
      chunks: [],
      startedAt: Date.now(),
      cancelled: false,
      stream,
      groupId: group.id,
      replyTo: pendingReplyMessageId || null
    };

    simpoActiveVoiceSession = voiceSession;

    simpoVoiceRecorder = voiceSession.recorder;
    simpoVoiceChunks = voiceSession.chunks;
    simpoVoiceStartedAt = voiceSession.startedAt;
    simpoVoiceCancelled = false;
    simpoVoiceRecording = true;

    const voiceButton = document.querySelector(
      '.composer-btn[data-action="voice-message"]'
    );

    if (voiceButton) {
      voiceButton.classList.add("is-recording");
      voiceButton.textContent = "🔴";
      voiceButton.setAttribute("aria-label", "Stop and send voice message");
    }

    const attachmentButton = document.querySelector(
      '.composer-btn[data-action="attachment"]'
    );

    if (attachmentButton) {
      attachmentButton.dataset.action = "cancel-voice-recording";
      attachmentButton.textContent = "×";
      attachmentButton.setAttribute("aria-label", "Cancel voice recording");
    }

    voiceSession.recorder.ondataavailable = event => {
      if (event.data?.size > 0) {
        voiceSession.chunks.push(event.data);
      }
    };

    voiceSession.recorder.onerror = () => {
      voiceSession.stream.getTracks().forEach(track => track.stop());

      if (simpoActiveVoiceSession === voiceSession) {
        simpoActiveVoiceSession = null;
        simpoVoiceRecording = false;
        simpoVoiceChunks = [];
        simpoVoiceRecorder = null;
        simpoVoiceCancelled = false;
        simpoVoiceProcessing = false;
        resetSimpoVoiceButtons();
      }

      alert("Recording failed. Please try again.");
    };

    voiceSession.recorder.onstop = async () => {
      simpoVoiceProcessing = true;

      const recordedChunks = [...voiceSession.chunks];
      const recordedStartedAt = voiceSession.startedAt;
      const recordedMimeType =
        voiceSession.recorder?.mimeType || "audio/webm";

      voiceSession.stream.getTracks().forEach(track => track.stop());

      if (simpoActiveVoiceSession === voiceSession) {
        simpoActiveVoiceSession = null;
        simpoVoiceRecording = false;
        simpoVoiceChunks = [];
        simpoVoiceRecorder = null;
        simpoVoiceCancelled = false;
        resetSimpoVoiceButtons();
      }

      if (voiceSession.cancelled) {
        simpoVoiceProcessing = false;
        return;
      }

  const durationSeconds = Math.round(
    (Date.now() - recordedStartedAt) / 1000
  );

  if (!recordedChunks.length) {
    alert("No audio was recorded. Please try again.");
    simpoVoiceProcessing = false;
    return;
  }

  if (durationSeconds > 180) {
    alert("Voice messages can be up to 3 minutes long.");
    simpoVoiceProcessing = false;
    return;
  }

  const audioBlob = new Blob(recordedChunks, {
    type: recordedMimeType
  });

  if (audioBlob.size > 10 * 1024 * 1024) {
    alert("This recording is too large. Please record a shorter message.");
    simpoVoiceProcessing = false;
    return;
  }

      const pendingVoiceId = uid("voice-pending");
      let localAudioUrl = "";

      try {
        // 1. Save the actual recording on this device first.
        await simpoSaveOfflineAudio(pendingVoiceId, audioBlob);

        localAudioUrl = URL.createObjectURL(audioBlob);

        // 2. Show the voice message immediately, even offline.
        const localVoiceMessage = {
          id: pendingVoiceId,
          member: state.currentUser.id,
          sender: state.currentUser,
          text: "",
          type: "voice",
          mediaUrl: localAudioUrl,
          localAudioKey: pendingVoiceId,
          durationSeconds,
          createdAt: new Date().toISOString(),
          read: true,
          replyTo: voiceSession.replyTo,
          failed: false,
          pending: true
        };

        if (!state.messages[group.id]) {
          state.messages[group.id] = [];
        }

        state.messages[group.id].push(localVoiceMessage);

        state.messages[group.id].sort(
          (a, b) =>
            new Date(a.createdAt) - new Date(b.createdAt)
        );

        pendingReplyMessageId = null;
        activeMessageActionId = null;

        saveState();
         
       if (
          state.screen === "group-chat" &&
          state.selectedGroup === group.id &&
          !simpoActiveVoiceSession
       ) {
          renderGroupChat();
       }

        // 3. Prepare the recording for upload.
        const audioDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();

          reader.onload = () => resolve(reader.result);
          reader.onerror = () =>
            reject(new Error("Unable to prepare the audio recording."));

          reader.readAsDataURL(audioBlob);
        });

        const response = await fetch(SIMPOCHAT_ACCESS_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            "Content-Type": "application/json"
          },
           body: JSON.stringify({
              action: "send_message",
              group_id: group.id,
              client_message_id: pendingVoiceId,
              content_type: "audio",
              audio_data_url: audioDataUrl,
            duration_seconds: durationSeconds,
            reply_to: localVoiceMessage.replyTo
          })
        });

        const data = await response.json();

        if (!response.ok || !data.allowed || !data.message) {
          throw new Error(
            data.message || "Unable to send voice message."
          );
        }

// 4. Replace or reconcile the local message with the saved server message.
const saved = data.message;
const groupMessages = safeArray(state.messages[group.id]);

const savedVoiceMessage = {
  id: saved.id,
  clientMessageId: saved.client_message_id || pendingVoiceId,
  member: saved.sender_id,
  sender: state.currentUser,
  text: saved.text || "",
  type: "voice",
  mediaUrl: saved.media_url || localAudioUrl,
  localAudioKey: saved.media_url ? null : pendingVoiceId,
  durationSeconds: saved.duration_seconds || durationSeconds,
  createdAt: saved.created_at || localVoiceMessage.createdAt,
  read: true,
  replyTo: saved.reply_to || localVoiceMessage.replyTo,
  expiresAt: saved.expires_at,
  failed: false,
  pending: false
};

const localIndex = groupMessages.findIndex(message =>
  message.id === pendingVoiceId ||
  message.clientMessageId === pendingVoiceId ||
  message.id === saved.id
);

if (localIndex !== -1) {
  groupMessages[localIndex] = savedVoiceMessage;
} else {
  groupMessages.push(savedVoiceMessage);
}

        groupMessages.sort(
          (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
        );

        state.messages[group.id] = groupMessages;

        // The server has saved the recording, so remove the local audio
        // copy only when the server returned its own playable media URL.
        if (saved.media_url) {
          await simpoDeleteOfflineAudio(pendingVoiceId);
          URL.revokeObjectURL(localAudioUrl);
        }

        saveState();
         
       if (
          state.screen === "group-chat" &&
          state.selectedGroup === group.id &&
          !simpoActiveVoiceSession
       ) {
          renderGroupChat();
       }

      } catch (error) {
        console.error("SimpoChat voice message error:", error);

        // Keep the local message and its audio for the upcoming retry step.
        const groupMessages = safeArray(state.messages[group.id]);
        const localMessage = groupMessages.find(
          message => message.id === pendingVoiceId
        );

        if (localMessage) {
          localMessage.failed = true;
          localMessage.pending = false;
          localMessage.mediaUrl = localAudioUrl;
          saveState();
           
       if (
          state.screen === "group-chat" &&
          state.selectedGroup === group.id &&
          !simpoActiveVoiceSession
       ) {
          renderGroupChat();
       }
           
        } else {
          alert(
            error.message || "Unable to save the voice message on this device."
          );
        }
      }

      simpoVoiceProcessing = false;
    };

    voiceSession.recorder.start();

    showSimpoVoiceFirstTip();

  } catch (error) {
     simpoVoiceStarting = false;
     
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }

    simpoVoiceRecording = false;

const voiceButton = document.querySelector(
  '.composer-btn[data-action="voice-message"]'
);

if (voiceButton) {
  voiceButton.classList.remove("is-recording");
  voiceButton.textContent = "🎙";
  voiceButton.setAttribute("aria-label", "Voice message");
}

    console.error("SimpoChat microphone error:", error);

    alert(
      "Could not access your microphone. Please allow microphone permission and try again."
    );
  }
}


/* ---------------------------------------------------------
   COPY GROUP INVITATION LINK
   --------------------------------------------------------- */

async function copyGroupInviteLink() {

  const group = getGroup(state.selectedGroup);

  if (!group || !group.id) {
    alert("Could not find this group.");
    return;
  }

  const inviteUrl = new URL(
    window.location.origin + window.location.pathname
  );

  inviteUrl.searchParams.set("joinGroup", group.id);

  const inviteLink = inviteUrl.toString();

  try {

    if (
      navigator.clipboard &&
      window.isSecureContext
    ) {

      await navigator.clipboard.writeText(inviteLink);

    } else {

      const copyInput = document.createElement("textarea");

      copyInput.value = inviteLink;
      copyInput.style.position = "fixed";
      copyInput.style.opacity = "0";

      document.body.appendChild(copyInput);

      copyInput.select();

      const copied = document.execCommand("copy");

      copyInput.remove();

      if (!copied) {
        throw new Error("Copy failed");
      }

    }

    alert(
      "Group invitation link copied! Share it with anyone you want to invite."
    );

  } catch (error) {

    console.error(
      "Group invitation link copy failed:",
      error
    );

    alert(
      "Unable to copy the group link. Please try again."
    );

  }

}


/* ---------------------------------------------------------
   GROUP PROFILE
   --------------------------------------------------------- */

function renderGroupProfile() {

  const temporaryChatFab =
    document.querySelector(
      "#temporaryChatFab"
    );

  if (temporaryChatFab) {
    temporaryChatFab.hidden = true;
  }

  const group =
    getGroup(
      state.selectedGroup
    );


  if (!group) {

    state.screen =
      "home";

    return render();

  }


  setHeader(
    group.name,
    "Group profile"
  );


  screen.innerHTML = `

    <div class="profile-page">


<div class="profile-hero">

  <button
    class="icon-btn profile-back"
    data-action="back"
  >
    ‹
  </button>
  
  ${
    isGroupAdmin(group)
      ? `
        <button
          class="icon-btn profile-admin-menu"
          data-action="group-admin-menu"
          aria-label="Group management"
          title="Group management"
        >
          ⋮
        </button>
      `
      : ""
  }

  <div class="profile-photo-wrap">

    <div
      class="profile-avatar ${group.photo ? "has-photo" : ""}"
      style="--h:${group.hue}"
    >
      ${
        group.photo
          ? `
            <img
              src="${group.photo}"
              alt="${esc(group.name)}"
            >
          `
          : esc(group.icon)
      }
    </div>


    ${
       (
  isGroupAdmin(group) &&
  (
    (
      group.approval_mode ||
      group.joinApproval
    ) === "admins" ||
    (
      group.creatorId ||
      group.created_by
    ) === state.currentUser?.id
  )
)
        ? `
          <button
            class="profile-notification-btn"
            data-action="group-notifications"
            aria-label="Group notifications"
          >
            🔔
            ${
              getGroupJoinNotifications(
                group.id
              ).length > 0
                ? `<span class="profile-notification-dot"></span>`
                : ""
            }
          </button>
        `
        : ""
    }

  </div>


  <p>
    ${group.members.length}
    members
  </p>


  <div class="profile-actions">

    <button
      class="secondary-btn"
      data-action="star-group"
    >
      ${
        isStarred(group.id)
          ? "★ Starred"
          : "☆ Star"
      }
    </button>
    
    <button
      class="secondary-btn"
      data-action="share-group"
    >
      ↗ Share Group
    </button>
    
  </div>

</div>


      <section class="profile-section">

        <div class="section-title">
          Category
        </div>

        <div class="chip-list">

          ${
            safeArray(
              group.category
            )
              .map(
                category => `
                  <span class="chip">
                    ${esc(category)}
                  </span>
                `
              )
              .join("")
          }

        </div>

      </section>


      <section class="profile-section">

        <div class="section-title">
          Members
        </div>


        <div class="member-list">

          ${
            safeArray(
              group.members
            )
              .map(
                member =>
                  renderMemberRow(
                    member,
                    group
                  )
              )
              .join("")
          }

        </div>

      </section>


      <section class="profile-section">

        <button
          class="danger-btn"
          data-action="leave-group"
        >
          Leave Group
        </button>

      </section>


    </div>

  `;


  /*
   * Keep the admin notification indicator
   * synchronized with Supabase while the
   * group profile is open.
   */
const approvalMode =
  group.approval_mode ||
  group.joinApproval ||
  "creator";

const creatorId =
  group.creatorId ||
  group.created_by ||
  "";

const canReceiveJoinNotifications =
  isGroupAdmin(group) &&
  (
    approvalMode === "admins" ||
    creatorId ===
      state.currentUser?.id
  );

  if (
    canReceiveJoinNotifications
  ) {

    startGroupJoinNotificationRefresh(
      group.id
    );


    loadGroupJoinNotifications(
      group.id
    ).then(() => {

      updateGroupNotificationDot(
        group.id
      );

    });

  } else {

    stopGroupJoinNotificationRefresh();

  }

}


/* ---------------------------------------------------------
   MEMBER ROW
   --------------------------------------------------------- */


function renderMemberRow(
  member,
  group
) {

  return `

    <button
    class="member-row"
    data-member-id="${esc(member.id)}"
    data-group-id="${esc(group.id)}"
    ${member.id === state.currentUser?.id
      ? 'disabled aria-label="Your own profile"'
      : ""}
      >

      ${renderUserAvatar(
        member,
        "member-avatar"
      )}

      <span class="member-copy">

        <strong>
          ${esc(member.name)}
        </strong>

        ${
          member.id ===
          state.currentUser.id
            ? `
              <span>
                You
              </span>
            `
            : ""
        }

      </span>

    </button>

  `;

}


/* ---------------------------------------------------------
   GROUP MANAGEMENT — SUPABASE CONNECTION
   --------------------------------------------------------- */

const SIMPOCHAT_GROUP_MANAGEMENT_URL =
  "https://uaxxzgkvjzemsevuzlcw.supabase.co/functions/v1/simpochat-group-management";


async function simpoGroupManagement(action, payload = {}) {
  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (!sessionToken) {
    throw new Error(
      "Your session has expired. Please reopen SimpoChat."
    );
  }

  const response = await fetch(
    SIMPOCHAT_GROUP_MANAGEMENT_URL,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${sessionToken}`
      },

      body: JSON.stringify({
        action,
        ...payload
      })
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok || result.allowed !== true) {
    throw new Error(
      result.message ||
      "Group management request failed."
    );
  }

  return result;
}


/* ---------------------------------------------------------
   EDIT GROUP
   --------------------------------------------------------- */

function readGroupPhotoFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      resolve("");
      return;
    }

    const reader = new FileReader();

    reader.onload = () => {
      resolve(String(reader.result || ""));
    };

    reader.onerror = () => {
      reject(
        new Error("Could not read the selected photo.")
      );
    };

    reader.readAsDataURL(file);
  });
}


async function openEditGroupModal() {
  const group = getGroup(state.selectedGroup);

  if (!group) {
    alert("Group not found.");
    return;
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close>

      <div class="modal simpo-edit-group-modal">

        <div class="modal-head simpo-edit-group-sticky-head">

          <div class="modal-title">
            Edit Group
          </div>

          <button
            type="button"
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>

        </div>


        <form id="simpoEditGroupForm">

          <div class="field">

            <label for="simpoGroupName">
              Group name
            </label>

            <input
              id="simpoGroupName"
              name="name"
              required
              maxlength="80"
              pattern="[^\\s]+"
              value="${esc(group.name || "")}"
            >

            <small>
              Use a name without spaces.
            </small>

          </div>


          <div class="field">

            <label for="simpoGroupIcon">
              Group icon or emoji
            </label>

            <input
              id="simpoGroupIcon"
              name="icon"
              maxlength="16"
              value="${esc(group.icon || "👥")}"
            >

          </div>


          <div class="field">

            <label for="simpoGroupCategory">
              Categories
            </label>

            <input
              id="simpoGroupCategory"
              name="category"
              value="${esc(
                safeArray(group.category).join(", ")
              )}"
            >

            <small>
              Separate categories with commas.
            </small>

          </div>


          <div class="field simpo-choice-field">

            <label>
              Who can join?
            </label>

            <div class="simpo-choice-grid">

              <label class="simpo-choice-card">

                <input
                  type="radio"
                  name="join_mode"
                  value="open"
                  ${
                    (group.join_mode || group.joinPolicy) !== "approval"
                      ? "checked"
                      : ""
                  }
                >

                <span>Anyone can join</span>

              </label>

              <label class="simpo-choice-card">

                <input
                  type="radio"
                  name="join_mode"
                  value="approval"
                  ${
                    (group.join_mode || group.joinPolicy) === "approval"
                      ? "checked"
                      : ""
                  }
                >

                <span>Approval required</span>

              </label>

            </div>

          </div>


          <div
            class="field simpo-choice-field simpo-approval-settings"
            id="simpoApprovalSettings"
            ${
              (group.join_mode || group.joinPolicy) !== "approval"
                ? "hidden"
                : ""
            }
          >

            <label>
              Who can approve join requests?
            </label>

            <div class="simpo-choice-grid">

              <label class="simpo-choice-card">

                <input
                  type="radio"
                  name="approval_mode"
                  value="creator"
                  ${
                    (group.approval_mode || group.joinApproval) !== "admins"
                      ? "checked"
                      : ""
                  }
                >

                <span>Creator only</span>

              </label>

              <label class="simpo-choice-card">

                <input
                  type="radio"
                  name="approval_mode"
                  value="admins"
                  ${
                    (group.approval_mode || group.joinApproval) === "admins"
                      ? "checked"
                      : ""
                  }
                >

                <span>Creator and admins</span>

              </label>

            </div>

          </div>


          <div class="field simpo-group-photo-field">

            <label for="simpoGroupPhoto">
              Group photo
            </label>

            <div class="simpo-group-photo-preview-wrap">

              <img
                id="simpoGroupPhotoPreview"
                class="simpo-group-photo-preview"
                src="${esc(group.photo || "")}"
                alt="Group photo preview"
                ${group.photo ? "" : "hidden"}
              >

              <div
                id="simpoGroupPhotoPlaceholder"
                class="simpo-group-photo-placeholder"
                ${group.photo ? "hidden" : ""}
              >
                <span>＋</span>
                <small>Photo preview</small>
              </div>

            </div>

            <input
              id="simpoGroupPhoto"
              name="photo"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
            >

            <small class="simpo-photo-hint">
              Preview your photo before saving. You can change it anytime.
            </small>

          </div>


          ${
            group.photo
              ? `
                <label class="setting-row">

                  <span class="setting-copy">
                    <strong>
                      Remove current group photo
                    </strong>
                  </span>

                  <input
                    type="checkbox"
                    name="remove_photo"
                    value="yes"
                  >

                </label>
              `
              : ""
          }


          <button
            class="primary-btn"
            type="submit"
          >
            Save Changes
          </button>

        </form>

      </div>

    </div>
  `;


  const form = modalRoot.querySelector(
    "#simpoEditGroupForm"
  );


  /* Show approval settings only when approval is required. */

  const joinModeInputs = form.querySelectorAll(
    'input[name="join_mode"]'
  );

  const approvalSettings = form.querySelector(
    "#simpoApprovalSettings"
  );

  joinModeInputs.forEach(input => {
    input.addEventListener("change", () => {
      approvalSettings.hidden =
        input.value !== "approval";
    });
  });

   
  /* Live group photo preview */

  const groupPhotoInput = form.querySelector(
    "#simpoGroupPhoto"
  );

  const groupPhotoPreview = form.querySelector(
    "#simpoGroupPhotoPreview"
  );

  const groupPhotoPlaceholder = form.querySelector(
    "#simpoGroupPhotoPlaceholder"
  );

  let croppedGroupPhotoFile = null;

  groupPhotoInput.addEventListener("change", async () => {
    const file = groupPhotoInput.files?.[0];

    if (!file) {
      return;
    }

    if (!file.type.startsWith("image/")) {
      alert("Please select an image file.");
      groupPhotoInput.value = "";
      return;
    }

    try {
      const croppedFile =
        await window.simpoOpenSquarePhotoCropper(file);

      if (!croppedFile) {
        groupPhotoInput.value = "";
        return;
      }

      croppedGroupPhotoFile = croppedFile;

      const previewUrl =
        URL.createObjectURL(croppedFile);

      groupPhotoPreview.src = previewUrl;
      groupPhotoPreview.hidden = false;

      groupPhotoPlaceholder.hidden = true;

      /* A newly selected photo cancels photo removal. */

      const removePhotoCheckbox = form.querySelector(
        '[name="remove_photo"]'
      );

      if (removePhotoCheckbox) {
        removePhotoCheckbox.checked = false;
      }

    } catch (error) {
      console.error(
        "Group photo cropping failed:",
        error
      );

      alert(
        error.message || "Unable to crop group photo."
      );

      groupPhotoInput.value = "";
    }
  });

   
  form.addEventListener("submit", async event => {
    event.preventDefault();

    const submitButton = form.querySelector(
      'button[type="submit"]'
    );

    submitButton.disabled = true;
    submitButton.textContent = "Saving…";


    try {
      const data = new FormData(form);

      const photoFile =
        croppedGroupPhotoFile || data.get("photo");

      const photoDataUrl =
        photoFile instanceof File && photoFile.size
          ? await readGroupPhotoFile(photoFile)
          : "";


      const result = await simpoGroupManagement(
        "edit",
        {
          group_id: state.selectedGroup,

          name: String(
            data.get("name") || ""
          ).trim(),

          icon: String(
            data.get("icon") || ""
          ).trim(),

          category: String(
            data.get("category") || ""
          )
            .split(",")
            .map(value => value.trim())
            .filter(Boolean),

          join_mode: String(
            data.get("join_mode") || "open"
          ),

          approval_mode: String(
            data.get("approval_mode") || "creator"
          ),

          photo_data_url: photoDataUrl,

          remove_photo:
            data.get("remove_photo") === "yes"
        }
      );


      /* Update the local group with saved data. */

      Object.assign(group, {
        name: result.group.name,
        icon: result.group.icon || "👥",
        photo: result.group.photo_url || "",
        category: safeArray(result.group.category),

        join_mode: result.group.join_mode,
        joinPolicy: result.group.join_mode,

        approval_mode: result.group.approval_mode,
        joinApproval: result.group.approval_mode
      });


      saveState();

      modalRoot.innerHTML = "";

      renderGroupProfile();

    } catch (error) {
      alert(
        error.message ||
        "Unable to save group changes."
      );

      submitButton.disabled = false;
      submitButton.textContent = "Save Changes";
    }

  });

}


/* ---------------------------------------------------------
   GROUP ADMIN MENU
   --------------------------------------------------------- */

function openGroupAdminMenu() {
  const group = getGroup(state.selectedGroup);

  if (!group || !isGroupAdmin(group)) {
    alert("Only group admins can open this menu.");
    return;
  }

  modalRoot.innerHTML = `
    <div
      class="modal-backdrop"
      data-close
    >
      <div class="modal">

        <div class="modal-head">
          <div class="modal-title">
            Group Management
          </div>

          <button
            type="button"
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div class="menu-list">

          <button
            type="button"
            class="menu-item"
            data-action="edit-group"
          >
            <div class="menu-icon">✎</div>
            <div>
              <strong>Edit Group</strong>
              <span>Change the group name, photo and details.</span>
            </div>
          </button>

          <button
            type="button"
            class="menu-item"
            data-action="manage-group-admins"
          >
            <div class="menu-icon">♙</div>
            <div>
              <strong>Manage Admins</strong>
              <span>Choose who can manage this group.</span>
            </div>
          </button>

          <button
            type="button"
            class="menu-item"
            data-action="manage-group-members"
          >
            <div class="menu-icon">♧</div>
            <div>
              <strong>Manage Members</strong>
              <span>Remove members from this group.</span>
            </div>
          </button>

        </div>

      </div>
    </div>
  `;
}


async function openGroupPeopleManager(mode = "members") {
  const group = getGroup(state.selectedGroup);

  if (!group || !isGroupAdmin(group)) {
    alert("Only group admins can manage this group.");
    return;
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-head">
          <div class="modal-title">
            ${mode === "admins" ? "Manage Admins" : "Manage Members"}
          </div>
          <button class="close-btn" data-close>×</button>
        </div>
        <p style="padding:20px;text-align:center;">
          Loading members...
        </p>
      </div>
    </div>
  `;

  try {
    const result = await simpoGroupManagement("get", {
      group_id: state.selectedGroup
    });

    const members = safeArray(result.group?.members);
    const canManageAdmins = result.can_manage_admins === true;

    if (mode === "admins" && !canManageAdmins) {
      alert("Only the group creator can manage admins.");
      openGroupAdminMenu();
      return;
    }

    const creatorId = String(
      result.group?.created_by ||
      group.creatorId ||
      ""
    );

    group.members = members.map(member => ({
      id: member.id,
      name: member.name || "Member",
      avatar: member.name?.charAt(0)?.toUpperCase() || "?",
      avatarImage: member.avatar_url || "",
      role: member.role || "member"
    }));

    saveState();

    const memberRows = members.map(member => {
      const id = String(member.id);
      const role = member.role || "member";
      const creator = id === creatorId || role === "creator";
      const me = id === String(state.currentUser.id);

      let actionButton = "";

      if (mode === "admins" && !creator && !me) {
        const nextRole = role === "admin" ? "member" : "admin";

        actionButton = `
          <button
            class="group-management-action ${role === "admin" ? "group-management-remove" : "group-management-promote"}"
            data-action="group-admin-role"
            data-user-id="${esc(id)}"
            data-role="${nextRole}"
          >
            ${role === "admin" ? "Remove admin" : "Make admin"}
          </button>
        `;
      }

      if (
        mode === "members" &&
        !creator &&
        !me &&
        (role !== "admin" || canManageAdmins)
      ) {
        actionButton = `
          <button
            class="group-management-action group-management-remove"
            data-action="group-member-remove"
            data-user-id="${esc(id)}"
          >
            Remove
          </button>
        `;
      }

      return `
        <div class="menu-item"
          style="display:flex;align-items:center;gap:12px;">

          <div class="menu-icon">
            ${esc((member.name || "M").charAt(0).toUpperCase())}
          </div>

          <div style="flex:1;min-width:0;">
            <strong>
              ${esc(member.name || "Member")}
              ${me ? "(You)" : ""}
            </strong>
            <span>
              ${creator ? "Group creator" : role === "admin" ? "Admin" : "Member"}
            </span>
          </div>

          ${actionButton}
        </div>
      `;
    }).join("");

    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-close>
        <div class="modal">
          <div class="modal-head">
            <div class="modal-title">
              ${mode === "admins" ? "Manage Admins" : "Manage Members"}
            </div>
            <button class="close-btn" data-close>×</button>
          </div>

          <div class="menu-list">
            ${memberRows || "<p>No members found.</p>"}
          </div>
        </div>
      </div>
    `;

  } catch (error) {
    alert(error.message || "Unable to load group members.");
    openGroupAdminMenu();
  }
}


async function handleGroupAdminRoleChange(actionTarget) {
  const userId = actionTarget.dataset.userId;
  const role = actionTarget.dataset.role;

  if (!userId || !["admin", "member"].includes(role)) return;

  const message = role === "admin"
    ? "Make this member a group admin?"
    : "Remove this member's admin role?";

  if (!await simpoConfirm(message)) return;

  try {
    await simpoGroupManagement("set_admin", {
      group_id: state.selectedGroup,
      target_user_id: userId,
      role
    });

    await openGroupPeopleManager("admins");

  } catch (error) {
    alert(error.message || "Unable to update admin role.");
  }
}


async function handleGroupMemberRemoval(actionTarget) {
  const userId = actionTarget.dataset.userId;

  if (!userId) return;

  if (!await simpoConfirm("Remove this person from the group?")) {
    return;
  }

  try {
    await simpoGroupManagement("remove_member", {
      group_id: state.selectedGroup,
      target_user_id: userId
    });

    const group = getGroup(state.selectedGroup);

    if (group) {
      group.members = safeArray(group.members).filter(
        member => String(member.id) !== String(userId)
      );
    }

    saveState();

    await openGroupPeopleManager("members");

  } catch (error) {
    alert(error.message || "Unable to remove group member.");
  }
}


/* ---------------------------------------------------------
   CHAT MENU
   --------------------------------------------------------- */

function openChatMenu() {

  const group =
    getGroup(
      state.selectedGroup
    );

  if (!group) {
    return;
  }


  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            ${esc(group.name)}
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <div class="menu-list">


          <button
            class="menu-item"
            data-action="group-profile"
          >

            <div class="menu-icon">
              👥
            </div>

            <div>

              <strong>
                Group profile
              </strong>

              <span>
                View members and group information.
              </span>

            </div>

          </button>


          <button
            class="menu-item"
            data-action="group-report"
          >

            <div class="menu-icon">
              ⚑
            </div>

            <div>

              <strong>
                Report
              </strong>

              <span>
                Report this group.
              </span>

            </div>

          </button>


          <button
            class="menu-item"
            data-action="leave-group"
          >

            <div class="menu-icon">
              ⎋
            </div>

            <div>

              <strong>
                Exit and delete group
              </strong>

              <span>
                Leave this group and remove it from Home.
              </span>

            </div>

          </button>


          <button
            class="menu-item"
            data-action="export-chat"
          >

            <div class="menu-icon">
              ⇧
            </div>

            <div>

              <strong>
                Export chat
              </strong>

              <span>
                Select a member to start a temporary chat.
              </span>

            </div>

          </button>


        </div>

      </div>

    </div>

  `;
}


/* ---------------------------------------------------------
   LEAVE GROUP
   --------------------------------------------------------- */

async function leaveCurrentGroup() {
  const id =
    state.selectedGroup;

  const group =
    getGroup(id);

  if (!group) {
    return;
  }

  const confirmed = await simpoConfirm(
    `Leave "${group.name}" and remove it from Home?`
  );

  if (!confirmed) {
    return;
  }

  // STEP 1: Ask Supabase to remove this user's membership
  const sessionToken =
    localStorage.getItem(SESSION_TOKEN_KEY);

  if (!sessionToken) {
    alert("Please sign in again before leaving this group.");
    return;
  }

  try {
    const response = await fetch(
      SIMPOCHAT_ACCESS_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + sessionToken
        },
        body: JSON.stringify({
          action: "leave_group",
          group_id: id
        })
      }
    );

    const result = await response.json();

    if (!response.ok || result.allowed !== true) {
      throw new Error(
        result.message || "Unable to leave this group."
      );
    }

  } catch (error) {
    alert(
      error.message ||
      "Unable to leave this group. Please try again."
    );

    return;
  }

  // STEP 2: Remove the group from this user's Home
  state.groups =
    state.groups.filter(
      item =>
        item.id !== id
    );

  state.starred =
    state.starred.filter(
      groupId =>
        groupId !== id
    );

  state.archived =
    state.archived.filter(
      groupId =>
        groupId !== id
    );

  delete state.messages[id];

  state.selectedGroup =
    null;

  state.screen =
    "home";

  saveState();

  modalRoot.innerHTML = "";

  render();
}


/* ---------------------------------------------------------
   START TEMPORARY CHAT
   --------------------------------------------------------- */

async function startTemporaryChat(memberId) {

  const group = getGroup(state.selectedGroup);

  if (!group) {
    return;
  }

  const member = getMember(group, memberId);

  if (!member) {
    return;
  }

  state.selectedMember = member.id;

  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (sessionToken) {
    try {
      const response = await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action: "get_member_profile",
            member_id: member.id
          })
        }
      );

      const data = await response.json();

      if (
        response.ok &&
        data.allowed === true &&
        data.member
      ) {
        Object.assign(member, data.member);
      } else {
        console.warn(
          "Could not load member profile:",
          data.message
        );
      }

    } catch (error) {
      console.error(
        "Unable to load member occupation:",
        error
      );
    }
  }

  openTemporaryChatInvite(member);
}


/* ---------------------------------------------------------
   TEMPORARY CHAT INVITATION
   --------------------------------------------------------- */

function openTemporaryChatInvite(
  member
) {

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            Temporary Chat
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <div class="invite-card">

          ${renderUserAvatar(
             member,
             "profile-avatar small"
          )}


          <h3>
            ${esc(member.name)}
          </h3>
          
          
          <div class="invite-occupation">
          ${(Array.isArray(member.occupation)
             ? member.occupation
             : member.occupation
             ? [member.occupation]
             : []
            ).map(value => {
               const occupations = {
                  "Married": ["👩‍❤️‍👨", "Married"],
                  "Working": ["💼", "Working / Employed"],
                  "Student": ["🎓", "Student"],
                  "Entrepreneur": ["🚀", "Entrepreneur"],
                  "Self-employed": ["🏢", "Self-employed"],
                  "Freelancer": ["💻", "Freelancer"],
                  "Unemployed": ["🔍", "Unemployed"],
                  "Single": ["💖", "Single"],
                  "Retired": ["🏖️", "Retired"],
                  "Other": ["✨", "Other"],
                  "Prefer not to say": ["🤐", "Prefer not to say"]
               };
               
               const [emoji, label] =
                  occupations[value] || ["•", value];
               
               return `
               <span class="occupation-chip">
               <span class="occupation-emoji">${emoji}</span>
               <span class="occupation-label">${esc(label)}</span>
               </span>
               `;
            }).join("") || "Occupation not specified"}
         </div>


          <p>
            Send a temporary chat invitation.
            The chat only begins after the other
            person accepts.
          </p>


          <button
            class="primary-btn"
            data-temp-invite="${esc(member.id)}"
          >
            Send Invitation
          </button>


          <button
            class="secondary-btn report-member-btn"
            data-action="report-member"
            data-report-member-id="${esc(member.id)}"
            data-report-member-name="${esc(member.name)}"
          >
            ⚑ Report Member
          </button>

        </div>

      </div>

    </div>

  `;
}


async function temporaryChatRequest(action, payload = {}) {

  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  if (!sessionToken) {
    throw new Error(
      "Your SimpoChat session is unavailable. Please try again."
    );
  }

  const response = await fetch(
    SIMPOCHAT_ACCESS_URL,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${sessionToken}`
      },

      body: JSON.stringify({
        action,
        ...payload
      })
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.allowed !== true) {
    throw new Error(
      data.message || "Temporary Chat request failed."
    );
  }

  return data;
}

/* =========================================================
   SIMPOCHAT — PHONE NOTIFICATION SETUP
   ========================================================= */

function simpoPushBase64ToBytes(base64String) {

  const padding = "=".repeat(
    (4 - base64String.length % 4) % 4
  );

  const base64 = (
    base64String + padding
  )
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const raw = atob(base64);

  return Uint8Array.from(
    [...raw].map(character =>
      character.charCodeAt(0)
    )
  );

}


async function initializeSimpoPushNotifications() {

  const button = document.getElementById(
    "simpoPushNotificationsButton"
  );

  const status = document.getElementById(
    "simpoPushNotificationStatus"
  );

  if (!button || !status) return;

  function setPushToggle(enabled) {
    button.setAttribute(
      "aria-checked",
      enabled ? "true" : "false"
    );

    button.classList.toggle(
      "is-on",
      enabled
    );
  }

  setPushToggle(false);
  button.disabled = true;

  try {

    if (
      !("Notification" in window) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window)
    ) {

      status.textContent =
        "Phone notifications are not supported by this browser.";

      setPushToggle(false);
       
      return;
    }


    const keyData = await temporaryChatRequest(
      "get_push_public_key"
    );

    window.simpoPushPublicKey =
      keyData.public_key;


    const registration =
      await navigator.serviceWorker.ready;

    const subscription =
      await registration.pushManager.getSubscription();


    if (subscription) {

      await temporaryChatRequest(
        "save_push_subscription",
        {
          subscription: subscription.toJSON(),
          user_agent: navigator.userAgent
        }
      );

      setPushToggle(true);

      status.textContent =
        "Phone notifications are enabled on this device.";

    } else {

      setPushToggle(false);
       
      status.textContent =
        Notification.permission === "denied"
          ? "Notifications are blocked in your browser settings."
          : "Receive phone notifications when someone sends you a message.";

    }


    button.disabled = false;


    button.onclick = async () => {

      button.disabled = true;
      let newlyCreatedSubscription = null;

      try {

        const currentRegistration =
          await navigator.serviceWorker.ready;

        let currentSubscription =
          await currentRegistration.pushManager.getSubscription();


        /* TURN NOTIFICATIONS OFF */

        if (currentSubscription) {

          await temporaryChatRequest(
            "remove_push_subscription",
            {
              endpoint: currentSubscription.endpoint
            }
          );

          await currentSubscription.unsubscribe();

          setPushToggle(false);

          status.textContent =
            "Phone notifications are turned off on this device.";

          return;
        }


        /* REQUEST PERMISSION */

        const permissionPromise =
          Notification.permission === "default"
            ? Notification.requestPermission()
            : Promise.resolve(Notification.permission);

        const permission = await permissionPromise;


        if (permission !== "granted") {

          status.textContent =
            "Notification permission was not granted. Check your browser settings.";

          return;
        }


        /* CREATE PHONE SUBSCRIPTION */

        newlyCreatedSubscription =
          await currentRegistration.pushManager.subscribe({

            userVisibleOnly: true,

            applicationServerKey:
              simpoPushBase64ToBytes(
                window.simpoPushPublicKey
              )

          });


        /* SAVE SUBSCRIPTION TO SUPABASE */

        await temporaryChatRequest(
          "save_push_subscription",
          {
            subscription: newlyCreatedSubscription.toJSON(),
            user_agent: navigator.userAgent
          }
        );


        setPushToggle(true);

        status.textContent =
          "Phone notifications are now enabled on this device.";


      } catch (error) {

        console.error(
          "SimpoChat push notification setup:",
          error
        );

        // If saving failed, remove the newly created
        // browser subscription so the device stays OFF.
        if (newlyCreatedSubscription) {
          try {
            await newlyCreatedSubscription.unsubscribe();
          } catch (unsubscribeError) {
            console.error(
              "Unable to remove failed push subscription:",
              unsubscribeError
            );
          }

          setPushToggle(false);
        button.disabled = false;
        }

        status.textContent =
          error.message ||
          "Unable to set up phone notifications.";

      } finally {

        button.disabled = false;

      }

    };


  } catch (error) {

    console.error(
      "SimpoChat notification initialization:",
      error
    );

    setPushToggle(false);

    status.textContent =
      error.message ||
      "Could not connect to the notification service.";

  }

}


async function syncTemporaryChatInvites() {

  try {

    const [
      inviteData,
      chatData
    ] = await Promise.all([

      temporaryChatRequest(
        "list_temporary_invites"
      ),

      temporaryChatRequest(
        "list_temporary_chats"
      )

    ]);

    // Received and outgoing pending invitations.

    state.temporaryInvites =
      safeArray(inviteData.invites);


    // Real active conversations from Supabase.

    state.temporaryChats =
      safeArray(chatData.conversations)
        .map(conversation => {

          const member =
            conversation.member || {};

          return {

            id: conversation.id,

            conversationId:
              conversation.id,

            memberId:
              member.id || "",

            memberName:
              member.name || "Member",

            avatarImage:
              member.avatarImage || "",

            member: {
              ...member,

              avatar:
                member.name
                  ?.charAt(0)
                  ?.toUpperCase() || "M"
            },

            groupId: null,

            createdAt:
              conversation.createdAt,

            status: "active",

            messages: []

          };

        })
        .filter(chat =>
          chat.id && chat.memberId
        );


    saveState();

  } catch (error) {

    console.error(
      "SimpoChat temporary chat sync failed:",
      error
    );

  }

}



// Track how many older messages remain on the server.
const temporaryChatHasMore = new Map();
// Show only the newest four messages when a temporary chat opens.
const temporaryChatVisibleCounts = new Map();
// Prevent multiple older-message requests for the same chat.
const temporaryChatOlderLoadInFlight = new Set();

async function loadTemporaryChatMessages(
  conversationId,
  options = {}
) {
  const pageSize = Math.min(
    50,
    Math.max(1, Number(options.limit) || 4)
  );

  const beforeCreatedAt =
    options.beforeCreatedAt || "";

  const request = {
    conversation_id: conversationId,
    limit: pageSize
  };

  if (beforeCreatedAt) {
    request.before_created_at = beforeCreatedAt;
  }

  const data = await temporaryChatRequest(
    "list_temporary_messages",
    request
  );

  // Preserve messages that are still pending or failed.
  const existingMessages = safeArray(
    state.messages[conversationId]
  );

  const localMessages = existingMessages.filter(
    message => message.pending || message.failed
  );

  const savedMessages = existingMessages.filter(
    message => !message.pending && !message.failed
  );

  const serverMessages = safeArray(
    data.messages
  ).map(message => {
    const contentType = message.content_type || "text";

    const mediaUrls = Array.isArray(message.media_urls)
      ? message.media_urls
      : [];

    const documentInfo = contentType === "document"
      ? mediaUrls.find(item =>
          item &&
          typeof item === "object" &&
          item.url
        ) || null
      : null;

    return {
      id: message.id,
      clientMessageId:
        message.client_message_id || null,
      member: message.sender_id,
      sender: message.sender || null,
      text: message.body || message.text || "",

      type:
        contentType === "audio" ? "voice" :
        contentType === "photos" ? "media" :
        contentType === "document"
          ? (
              String(documentInfo?.mime_type || "")
                .startsWith("audio/")
                ? "audio-file"
                : "document"
            )
          : "text",

      media: contentType === "photos"
        ? mediaUrls.map(url => ({
            type: "image",
            url
          }))
        : [],

      document: documentInfo,
      mediaUrl: message.media_url || "",
      durationSeconds: message.duration_seconds || 0,
      createdAt: message.created_at,
      replyTo: message.reply_to || null,
      read: true,
      pending: false,
      failed: false
    };
  });

  // Merge the new page with older messages already cached locally.
  const combinedMessages = [
    ...savedMessages,
    ...serverMessages,
    ...localMessages
  ];

  const mergedMessages = [];

  for (const message of combinedMessages) {
    const duplicateIndex = mergedMessages.findIndex(
      existing =>
        existing.id === message.id ||
        (
          message.clientMessageId &&
          (
            existing.id === message.clientMessageId ||
            existing.clientMessageId === message.clientMessageId
          )
        ) ||
        (
          existing.clientMessageId &&
          existing.clientMessageId === message.id
        )
    );

    if (duplicateIndex === -1) {
      mergedMessages.push(message);
      continue;
    }

    const existing = mergedMessages[duplicateIndex];

    // A confirmed server message replaces its local pending copy.
    if (
      !message.pending &&
      !message.failed &&
      (existing.pending || existing.failed)
    ) {
      mergedMessages[duplicateIndex] = message;
    }
  }

  mergedMessages.sort(
    (a, b) =>
      new Date(a.createdAt) - new Date(b.createdAt)
  );

  state.messages[conversationId] = mergedMessages;

  // Do not let a background newest-page refresh overwrite
  // the older-page status already established by scrolling.
  if (
    beforeCreatedAt ||
    !temporaryChatHasMore.has(conversationId)
  ) {
    temporaryChatHasMore.set(
      conversationId,
      Boolean(data.has_more)
    );
  }

  saveState();

  return state.messages[conversationId];
}


// Load four older messages when the user scrolls upward.
async function loadOlderTemporaryChatMessages(
  conversationId,
  messagesBox
) {
  if (
    state.screen !== "temporary-chat" ||
    state.selectedTemporaryChatId !== conversationId ||
    temporaryChatOlderLoadInFlight.has(conversationId)
  ) {
    return;
  }

  const allMessages = safeArray(
    state.messages[conversationId]
  );

  const visibleCount =
    temporaryChatVisibleCounts.get(conversationId) || 4;

  // Reveal older messages already stored in the local cache first.
  if (allMessages.length > visibleCount) {
    const oldHeight = messagesBox.scrollHeight;

    temporaryChatVisibleCounts.set(
      conversationId,
      Math.min(allMessages.length, visibleCount + 4)
    );

    renderTemporaryChat(conversationId, {
      skipLoad: true,
      autoScroll: false,
      preserveScroll: true
    });

    requestAnimationFrame(() => {
      const updatedBox =
        document.querySelector("#messages");

      if (updatedBox) {
        updatedBox.scrollTop +=
          updatedBox.scrollHeight - oldHeight;
      }
    });

    return;
  }

  // Nothing older remains on the server.
  if (temporaryChatHasMore.get(conversationId) !== true) {
    return;
  }

  const oldestMessage = allMessages[0];

  if (!oldestMessage?.createdAt) {
    return;
  }

  temporaryChatOlderLoadInFlight.add(conversationId);

  const oldHeight = messagesBox.scrollHeight;

  try {
    await loadTemporaryChatMessages(conversationId, {
      limit: 4,
      beforeCreatedAt: oldestMessage.createdAt
    });

    if (
      state.screen !== "temporary-chat" ||
      state.selectedTemporaryChatId !== conversationId
    ) {
      return;
    }

    const updatedMessages = safeArray(
      state.messages[conversationId]
    );

    const currentVisibleCount =
      temporaryChatVisibleCounts.get(conversationId) || 4;

    // Reveal the newly loaded older messages.
    temporaryChatVisibleCounts.set(
      conversationId,
      Math.min(
        updatedMessages.length,
        currentVisibleCount + 4
      )
    );

    renderTemporaryChat(conversationId, {
      skipLoad: true,
      autoScroll: false,
      preserveScroll: true
    });

    requestAnimationFrame(() => {
      const updatedBox =
        document.querySelector("#messages");

      if (updatedBox) {
        updatedBox.scrollTop +=
          updatedBox.scrollHeight - oldHeight;
      }
    });

  } catch (error) {
    console.warn(
      "Could not load older temporary messages:",
      error
    );
  } finally {
    temporaryChatOlderLoadInFlight.delete(conversationId);
  }
}


let temporaryChatSyncTimer = null;
let temporaryChatSyncInFlight = false;

function startTemporaryChatSync(conversationId) {

  if (temporaryChatSyncTimer) {
    clearInterval(temporaryChatSyncTimer);
    temporaryChatSyncTimer = null;
  }

  temporaryChatSyncTimer = setInterval(async () => {

    if (
      state.screen !== "temporary-chat" ||
      state.selectedTemporaryChatId !== conversationId
    ) {
      clearInterval(temporaryChatSyncTimer);
      temporaryChatSyncTimer = null;
      return;
    }

    if (temporaryChatSyncInFlight) return;

    temporaryChatSyncInFlight = true;

    try {

      const beforeIds = new Set(
        safeArray(state.messages[conversationId])
          .map(message => message.id)
      );

      const input = document.querySelector("#messageInput");
      const messagesBox = document.querySelector("#messages");

      const draft = input?.value || "";
      const wasFocused = document.activeElement === input;

      const wasAtBottom = messagesBox
        ? messagesBox.scrollHeight -
          messagesBox.scrollTop -
          messagesBox.clientHeight < 60
        : true;

      const previousScrollTop = messagesBox?.scrollTop || 0;
      await simpoRetryFailedTemporaryChatTexts(conversationId);
      await loadTemporaryChatMessages(conversationId);

      const newMessages = safeArray(
        state.messages[conversationId]
      ).filter(message =>
        !beforeIds.has(message.id) &&
        !message.pending &&
        !message.failed
      );

      if (newMessages.length) {

        await renderTemporaryChat(conversationId);

        const updatedInput =
          document.querySelector("#messageInput");

        const updatedMessages =
          document.querySelector("#messages");

        if (updatedInput) {
          updatedInput.value = draft;

          if (wasFocused) updatedInput.focus();
        }

        if (updatedMessages) {
          updatedMessages.scrollTop = wasAtBottom
            ? updatedMessages.scrollHeight
            : previousScrollTop;
        }

      }

    } catch (error) {

      console.warn(
        "Temporary Chat sync:",
        error
      );

    } finally {

      temporaryChatSyncInFlight = false;

    }

  }, 3000);

}


/* ---------------------------------------------------------
   TEMPORARY CHAT INBOX
   --------------------------------------------------------- */

async function renderTemporaryChatInbox(
  options = {}
) {

  /*
   * Show the page immediately.
   * Sync invitations and conversations
   * in the background instead of blocking.
   */

  if (!options.skipSync) {

    syncTemporaryChatInvites()
      .then(() => {

        // Refresh only if the user is
        // still viewing the temporary inbox.
        if (
          state.screen ===
          "temporary-chat-inbox"
        ) {

          renderTemporaryChatInbox({
            skipSync: true
          });

        }

      })
      .catch(error => {

        console.warn(
          "Temporary chat background sync failed:",
          error
        );

      });

  }

  setHeader(
    "Temporary Chat",
    "Private conversations"
  );

  state.temporaryChatTab =
    state.temporaryChatTab ||
    "messages";


  const temporaryChats =
    safeArray(
      state.temporaryChats
    );

  const temporaryInvites =
    safeArray(
      state.temporaryInvites
    ).filter(
      invite =>
        invite.to ===
          state.currentUser.id &&
        invite.status ===
          "pending"
    );


  screen.innerHTML = `

    <div class="temporary-chat-inbox">

      <!-- TWO MENUS -->

      <div
        class="temporary-chat-tabs"
        role="tablist"
      >

        <button
          class="
            temporary-chat-tab
            ${
              state.temporaryChatTab ===
              "messages"
                ? "active"
                : ""
            }
          "
          data-action="temporary-chat-messages"
          role="tab"
        >

          <span>
            Private Messages
          </span>

          ${
            temporaryChats.length
              ? `
                <b>
                  ${temporaryChats.length}
                </b>
              `
              : ""
          }

        </button>


        <button
          class="
            temporary-chat-tab
            ${
              state.temporaryChatTab ===
              "invites"
                ? "active"
                : ""
            }
          "
          data-action="temporary-chat-invites"
          role="tab"
        >

          <span>
            Received Invites
          </span>

          ${
            temporaryInvites.length
              ? `
                <b>
                  ${temporaryInvites.length}
                </b>
              `
              : ""
          }

        </button>

      </div>


      <!-- CONTENT -->

      <div
      class="temporary-chat-swipe"
      id="temporaryChatSwipe"
      >
      <section
      class="temporary-chat-swipe-page"
      data-tab="messages"
      >
      ${renderTemporaryMessages(temporaryChats)}
      </section>
      
      <section
      class="temporary-chat-swipe-page"
      data-tab="invites"
      >
      ${renderTemporaryInvites(temporaryInvites)}
      </section>
      </div>
      
      </div>
      
      `;
   
   bindTemporaryChatSwipe();

}


/* ---------------------------------------------------------
   TEMPORARY CHAT — PRIVATE MESSAGES
   --------------------------------------------------------- */

function renderTemporaryMessages(
  temporaryChats
) {

  if (!temporaryChats.length) {

    return `

      <div class="temporary-chat-empty">

        <div class="temporary-chat-empty-icon">
          💬
        </div>

        <h3>
          No temporary chats
        </h3>

        <p>
          Accepted temporary chat
          conversations will appear here.
        </p>

      </div>

    `;
  }


  return `

    <div class="temporary-chat-list">

      ${temporaryChats
        .map(chat => {

          const member =
             chat.member ||
             findMemberAcrossGroups(chat.memberId);

           if (!member) return "";

          const group =
            getGroup(
              chat.groupId
            );

          return `

            <button
              class="temporary-chat-item"
              data-temp-chat-id="${esc(chat.id)}"
            >

              ${renderUserAvatar(
                 member,
                 "temporary-chat-avatar"
              )}

              <span
                class="temporary-chat-copy"
              >

                <strong>
                  ${esc(member.name)}
                </strong>

                <small>
                  ${
                    group
                      ? `From ${esc(group.name)}`
                      : "Temporary Chat"
                  }
                </small>

              </span>


              <span
                class="temporary-chat-arrow"
              >
                ›
              </span>

            </button>

          `;

        })
        .join("")}

    </div>

  `;
}


/* ---------------------------------------------------------
   TEMPORARY CHAT — RECEIVED INVITES
   --------------------------------------------------------- */

function renderTemporaryInvites(
  temporaryInvites
) {

  if (!temporaryInvites.length) {

    return `

      <div class="temporary-chat-empty">

        <div class="temporary-chat-empty-icon">
          ✉
        </div>

        <h3>
          No received invites
        </h3>

        <p>
          Temporary Chat invitations from
          members of your groups will appear here.
        </p>

      </div>

    `;
  }


  return `

    <div class="temporary-chat-invite-list">

      ${temporaryInvites
        .map(invite => {

          const member =
  findMemberAcrossGroups(
    invite.from
  );

const memberName =
  member?.name ||
  invite.fromName ||
  "SimpoChat member";

const memberAvatar =
  member?.avatar ||
  memberName
    .charAt(0)
    .toUpperCase();

const memberAvatarImage =
  member?.avatarImage ||
  invite.fromAvatarUrl ||
  "";

const memberHue =
  member?.hue ??
  randomHue();

const group =
  getGroup(
    invite.groupId
  );

          return `

            <div
              class="temporary-chat-invite-card"
            >

              <div
                class="temporary-chat-invite-head"
              >

                ${renderUserAvatar(
                   {
                      name: memberName,
                      avatar: memberAvatar,
                      avatarImage: memberAvatarImage,
                      hue: memberHue
                   },
                   "temporary-chat-avatar"
                )}


                <div
                  class="temporary-chat-copy"
                >

                  <strong>
                    ${esc(memberName)}
                  </strong>

                  <small>
                    ${
                      group
                        ? `From ${esc(group.name)}`
                        : "Group member"
                    }
                  </small>

                </div>
                <button
                  class="temporary-chat-mute-btn"
                  data-action="mute-temporary-inviter"
                  data-user-id="${esc(invite.from)}"
                  title="Mute invitations from this member"
                  aria-label="Mute this member"
                >
                 🔇
               </button>
              </div>


              <p>
                Wants to start a
                temporary chat with you.
              </p>


              <div
                class="temporary-chat-invite-actions"
              >

                <button
                  class="secondary-btn"
                  data-action="reject-temporary-invite"
                  data-invite-id="${esc(
                    invite.id
                  )}"
                >
                  Reject
                </button>


                <button
                  class="primary-btn"
                  data-action="accept-temporary-invite"
                  data-invite-id="${esc(
                    invite.id
                  )}"
                >
                  Accept
                </button>

              </div>

            </div>

          `;

        })
        .join("")}

    </div>

  `;
}


/* ---------------------------------------------------------
   TEMPORARY CHAT PAGE
   --------------------------------------------------------- */

function scrollTemporaryChatToLatest(conversationId) {

  const scrollToBottom = () => {

    if (
      state.screen !== "temporary-chat" ||
      state.selectedTemporaryChatId !== conversationId
    ) {
      return;
    }

    const messagesBox =
      document.querySelector("#messages");

    if (messagesBox) {
      messagesBox.scrollTop =
        messagesBox.scrollHeight;
    }

  };


  requestAnimationFrame(() => {

    scrollToBottom();

    requestAnimationFrame(() => {

      scrollToBottom();

      setTimeout(
        scrollToBottom,
        100
      );

    });

  });

}


function bindTemporaryChatScrollButton(conversationId) {

  const messagesBox =
    document.querySelector("#messages");

  const button =
    document.querySelector("#temporaryChatScrollDown");

  if (!messagesBox || !button) {
    return;
  }

  function updateButton() {

    if (
      state.screen !== "temporary-chat" ||
      state.selectedTemporaryChatId !== conversationId
    ) {
      return;
    }

    const distanceFromBottom =
      messagesBox.scrollHeight -
      (
        messagesBox.scrollTop +
        messagesBox.clientHeight
      );

    button.classList.toggle(
      "visible",
      distanceFromBottom > 100
    );

  }

  messagesBox.addEventListener(
    "scroll",
    updateButton,
    {
      passive: true
    }
  );

  button.addEventListener(
    "click",
    () => {

      if (
        state.screen !== "temporary-chat" ||
        state.selectedTemporaryChatId !== conversationId
      ) {
        return;
      }

      messagesBox.scrollTo({
        top: messagesBox.scrollHeight,
        behavior: "smooth"
      });

    }
  );

  requestAnimationFrame(updateButton);

}


async function renderTemporaryChat(
  conversationId,
  options = {}
) {

  const autoScroll =
    options.autoScroll !== false;

  const skipLoad =
    options.skipLoad === true;

  const preserveScroll =
    options.preserveScroll === true;

  const savedWindowScrollY =
    window.scrollY ||
    document.documentElement.scrollTop ||
    0;
   
  const savedMessagesScrollTop =
    document.querySelector("#messages")?.scrollTop ||
    0;
   
  const existingMessageInput =
    document.querySelector("#messageInput");

  const savedMessageDraft =
    existingMessageInput?.dataset.conversationId === conversationId
      ? existingMessageInput.value
      : "";

  const shouldRestoreMessageFocus =
    existingMessageInput?.dataset.conversationId === conversationId &&
    document.activeElement === existingMessageInput;

  // Prevent an older request from rendering the wrong chat.
  if (
    state.screen !== "temporary-chat" ||
    state.selectedTemporaryChatId !== conversationId
  ) {
    return;
  }

  const chat = safeArray(
    state.temporaryChats
  ).find(item => item.id === conversationId);

  if (!chat) {
    state.screen = "temporary-chat-inbox";
    render();
    return;
  }

  const member = chat.member || {
    id: chat.memberId,
    name: chat.memberName || "Member",
    avatarImage: chat.avatarImage || "",
    avatar: "M",
    hue: 210
  };

const pseudoGroup = {
  id: conversationId,
  name: member.name,
  members: [
    state.currentUser,
    member
  ]
};

// Display only the newest messages in this temporary chat.
const allTemporaryMessages = safeArray(
  state.messages[conversationId]
);

const visibleMessageCount =
  temporaryChatVisibleCounts.get(conversationId) || 4;

const visibleTemporaryMessages =
  allTemporaryMessages.slice(-visibleMessageCount);

setHeader(member.name, "Temporary chat");

  screen.innerHTML = `
    <div class="chat-screen temporary-private-chat">

      <div class="chat-sticky-header">

        <div class="chat-header">

          <div class="chat-header-main">

            ${renderUserAvatar(
              member,
              "group-avatar small"
            )}

            <span class="chat-header-copy">
              <strong>${esc(member.name)}</strong>
              <span>Temporary chat</span>
            </span>

          </div>

          <div class="chat-header-actions">

            <button
              class="icon-btn"
              data-action="temporary-voice-call"
              aria-label="Voice call"
              title="Voice call"
            >☎</button>

            <button
              class="icon-btn"
              data-action="temporary-video-call"
              aria-label="Video call"
              title="Video call"
            >▣</button>

            <button
              class="temporary-chat-finish-btn"
              data-action="finish-temp-chat"
            >Finish</button>

          </div>

        </div>

      </div>

      <div class="messages" id="messages">
      ${
         visibleTemporaryMessages.length
         ? visibleTemporaryMessages
         .map(message =>
            renderMessage(message, pseudoGroup)
             )
         .join("")
         : `
              <div class="empty chat-empty">
                <div class="empty-icon">💬</div>
                <h3>Start your conversation</h3>
                <p>Messages here are private between you two.</p>
              </div>
            `
        }

      </div>
      
      <button
        type="button"
        class="chat-scroll-down"
        id="temporaryChatScrollDown"
        aria-label="Go to newest messages"
        title="Newest messages"
      >
        ⌄
      </button>
      
      ${
        pendingReplyMessageId
          ? (() => {
              const replyMessage = safeArray(
                state.messages[conversationId]
              ).find(
                message => message.id === pendingReplyMessageId
              );

              if (!replyMessage) return "";

              return `
                <div class="reply-composer-preview">
                  <div class="reply-composer-copy">
                    <strong>Replying to</strong>
                    <span>
                      ${esc(simpoGetReplyMessageLabel(replyMessage))}
                    </span>
                  </div>

                  <button
                    type="button"
                    class="reply-composer-close"
                    data-action="cancel-reply"
                    aria-label="Cancel reply"
                  >×</button>
                </div>
              `;
            })()
          : ""
      }

      <form class="message-composer" id="messageForm">

        <textarea
          id="messageInput"
          data-conversation-id="${esc(conversationId)}"
          rows="1"
          autocomplete="off"
          placeholder="Message ${esc(member.name)}"
          aria-label="Message"
        ></textarea>

        <button
          type="button"
          class="composer-btn"
          data-action="voice-message"
          aria-label="Voice message"
          title="Voice message"
        >🎙</button>
        
      <button
        type="submit"
        class="send-btn"
        aria-label="Send"
      >
       ➤
      </button>
 
     </form>

    </div>
  `;

  const refreshedMessageInput =
    document.querySelector("#messageInput");

  if (refreshedMessageInput) {
    refreshedMessageInput.value = savedMessageDraft;

    if (shouldRestoreMessageFocus) {
      refreshedMessageInput.focus({
        preventScroll: true
      });
    }
  }

  resetSimpoVoiceButtons();
   
  const form = document.querySelector("#messageForm");

  form?.addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
  });

    const input = document.querySelector("#messageInput");

  attachMessageLongPress();
  attachMediaImageViewer();
  initializeSimpoAudioPlayers();

const messagesBox =
  document.querySelector("#messages");

bindTemporaryChatScrollButton(conversationId);

// Load older messages when the user reaches the top.
if (messagesBox) {
  messagesBox.addEventListener(
    "scroll",
    () => {
      if (
        messagesBox.scrollTop <= 80 &&
        state.screen === "temporary-chat" &&
        state.selectedTemporaryChatId === conversationId
      ) {
        loadOlderTemporaryChatMessages(
          conversationId,
          messagesBox
        );
      }
    },
    { passive: true }
  );
}
   
if (messagesBox && autoScroll) {

  messagesBox.scrollTop =
    messagesBox.scrollHeight;

  scrollTemporaryChatToLatest(conversationId);

} else if (preserveScroll) {

  requestAnimationFrame(() => {

    const currentMessagesBox =
      document.querySelector("#messages");

    const scrollRoot =
      document.scrollingElement ||
      document.documentElement;

    if (scrollRoot) {
      scrollRoot.scrollTop =
        savedWindowScrollY;
    }

    if (currentMessagesBox) {
      currentMessagesBox.scrollTop =
        savedMessagesScrollTop;
    }

  });

}

  // Start automatic three-second message synchronization.
  startTemporaryChatSync(conversationId);

  // Load the latest messages in the background.
  if (!skipLoad) {
    loadTemporaryChatMessages(conversationId)
      .then(() => {
        if (
          state.screen !== "temporary-chat" ||
          state.selectedTemporaryChatId !== conversationId
        ) {
          return;
        }

        const input =
          document.querySelector("#messageInput");

        const draft = input?.value || "";
        const wasFocused =
          document.activeElement === input;

        // Preserve the user's current reading position.
        renderTemporaryChat(conversationId, {
          skipLoad: true,
          autoScroll: false,
          preserveScroll: true
        });

        const refreshedInput =
          document.querySelector("#messageInput");

        if (refreshedInput) {
          refreshedInput.value = draft;

          if (wasFocused) {
            refreshedInput.focus({
              preventScroll: true
            });
          }
        }
      })
      .catch(error => {
        console.warn(
          "Temporary Chat background refresh failed:",
          error
        );
      });
  }

}


async function startTemporaryChatCall(type) {

  const conversationId =
    state.selectedTemporaryChatId;

  const chat = safeArray(
    state.temporaryChats
  ).find(item => item.id === conversationId);

  if (!chat) return;

  try {

    const result = await callServiceRequest({
      action: "start_temporary_call",
      conversation_id: conversationId,
      call_type: type
    });

    const callId = result.call?.call_id;

    if (!callId) {
      throw new Error("Unable to create private call.");
    }

    const joinData = await callServiceRequest({
      action: "join_call",
      call_id: callId
    });

    activeCallContext = {
      id: callId,
      group: {
        name: chat.memberName || chat.member?.name || "Private chat"
      },
      type,
      isHost: true
    };

    renderLiveKitCallScreen();

    await connectLiveKitCall(joinData);

  } catch (error) {

    console.error("Private call error:", error);

    activeCallContext = null;

    showSimpoCallNotice(
      error.message || "Unable to start private call."
    );

  }

}


/* ---------------------------------------------------------
   FIND MEMBER ACROSS GROUPS
   --------------------------------------------------------- */

function findMemberAcrossGroups(
  memberId
) {

  for (
    const group of state.groups
  ) {

    const member =
      getMember(
        group,
        memberId
      );

    if (member) {
      return member;
    }

  }

  return null;
}

/* =========================================================
   SIMPOCHAT — SECTION 4/5
   POSTS + SEARCH + SETTINGS + VIDEO POST CREATION
   ========================================================= */

/* ---------------------------------------------------------
   SUPABASE POSTS + MEDIA HELPERS
   --------------------------------------------------------- */

let postsSyncInFlight = false;
let postsLastSyncedAt = 0;

async function simpoChatPostRequest(action, payload = {}) {
  const sessionToken = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!sessionToken) {
    throw new Error(
      "Your SimpoChat session has expired. Please reopen SimpoChat."
    );
  }

  const response = await fetch(SIMPOCHAT_ACCESS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${sessionToken}`
    },
    body: JSON.stringify({
      action,
      ...payload
    })
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.allowed !== true) {
    let errorMessage =
      data.message ||
      "SimpoChat could not complete this request.";

    if (data.diagnostic) {
      errorMessage +=
        "\n\nTechnical details:\n" +
        JSON.stringify(data.diagnostic, null, 2);
    }

    throw new Error(errorMessage);
  }

  return data;
}

function normalizeSupabasePost(row) {
  const metadata =
    row.metadata && typeof row.metadata === "object"
      ? row.metadata
      : {};

  const contentType =
    row.content_type === "photo"
      ? "photos"
      : row.content_type;

  const mediaUrls = Array.isArray(row.media_urls)
    ? row.media_urls.filter(
        url => typeof url === "string" && url
      )
    : [];

  return {
    id: row.id,

    author: row.author?.name || "Member",

    authorId:
      row.author?.id || row.author_id,

    authorAvatarUrl:
      row.author?.avatar_url || "",

    groupIds:
      Array.isArray(row.group_ids)
        ? row.group_ids
        : [],

    type: contentType,

    text: row.text || "",

    mediaUrl: row.media_url || "",

    photos:
      contentType === "photos"
        ? mediaUrls.map((url, index) => ({
            fileName:
              Array.isArray(metadata.fileNames)
                ? metadata.fileNames[index] || "Photo"
                : "Photo",
            mediaUrl: url
          }))
        : [],

    duration: Number(row.duration || 0),

    originalDuration:
      Number(metadata.originalDuration || row.duration || 0),

    trimStart:
      Number(metadata.trimStart || 0),

   trimEnd:
      Number(
         metadata.trimEnd ??
         (
            Number(metadata.trimStart || 0) +
            Number(row.duration || 0)
         )
      ),

    photoDuration:
      Number(metadata.photoDuration || PHOTO_SECONDS),

    createdAt:
      row.created_at
        ? new Date(row.created_at).getTime()
        : Date.now(),

    expiresAt:
      row.expires_at
        ? new Date(row.expires_at).getTime()
        : Date.now() + TWO_DAYS_MS,

    views: 0,
    reactions: 0,
    comments: 0
  };
}


async function syncPostsFromSupabase(force = false) {
  if (postsSyncInFlight) return;

  if (
    !force &&
    Date.now() - postsLastSyncedAt < 30000
  ) {
    return;
  }

  if (!localStorage.getItem(SESSION_TOKEN_KEY)) {
    return;
  }

  postsSyncInFlight = true;

  const syncStartedAt = Date.now();

  try {
    const data =
      await simpoChatPostRequest("list_posts");

    const currentPosts =
      safeArray(state.posts);

    const currentPostsById =
      new Map(
        currentPosts.map(post => [
          String(post.id),
          post
        ])
      );

    const serverPosts =
      (Array.isArray(data.posts) ? data.posts : [])
        .map(normalizeSupabasePost)
        .filter(post => post.expiresAt > Date.now())
        .map(serverPost => {

          const localPost =
            currentPostsById.get(
              String(serverPost.id)
            );

          if (!localPost) {
            return serverPost;
          }

          // Preserve locally updated post counters.
          return {
            ...serverPost,

            views:
              Number(localPost.views || 0),

            reactions:
              Number(localPost.reactions || 0),

            comments:
              Number(localPost.comments || 0)
          };
        });

    const serverPostIds =
      new Set(
        serverPosts.map(post =>
          String(post.id)
        )
      );

    // Keep genuinely new posts created during synchronization.
    const postsCreatedDuringSync =
      currentPosts.filter(post =>
        Number(post.createdAt) > syncStartedAt &&
        post.expiresAt > Date.now() &&
        !serverPostIds.has(String(post.id))
      );

    state.posts = [
      ...postsCreatedDuringSync,
      ...serverPosts
    ];

    postsLastSyncedAt = Date.now();

    saveState();

  } finally {
    postsSyncInFlight = false;
  }
}


async function trimSimpoChatVideoFile(
  file,
  startSeconds,
  durationSeconds
) {

  const start =
    Math.max(0, Number(startSeconds) || 0);

  const clipDuration =
    Math.min(
      MAX_VIDEO_SECONDS,
      Math.max(0.25, Number(durationSeconds) || 0)
    );

  const end =
    start + clipDuration;

  const video =
    document.createElement("video");

  const objectUrl =
    URL.createObjectURL(file);

  let stream = null;
  let recorder = null;

  video.preload = "auto";
  video.muted = false;
  video.playsInline = true;
  video.playbackRate = 1;
  video.src = objectUrl;

  const waitFor = (target, eventName) =>
    new Promise((resolve, reject) => {

      target.addEventListener(
        eventName,
        resolve,
        { once: true }
      );

      target.addEventListener(
        "error",
        () => reject(
          new Error("Unable to read this video.")
        ),
        { once: true }
      );

    });

  try {

    if (video.readyState < 1) {
      await waitFor(video, "loadedmetadata");
    }

    const actualEnd =
      Math.min(
        end,
        Number(video.duration) || end
      );

    const actualDuration =
      actualEnd - start;

    if (
      !Number.isFinite(actualDuration) ||
      actualDuration <= 0
    ) {
      throw new Error(
        "Choose a valid video trim range."
      );
    }

    // Keep short videos in their original format.

    const sourceDuration =
      Number(video.duration) || 0;

    const isWholeShortVideo =
      start <= 0.05 &&
      sourceDuration > 0 &&
      sourceDuration <= MAX_VIDEO_SECONDS &&
      Math.abs(actualEnd - sourceDuration) <= 0.25;

    if (isWholeShortVideo) {

      if (file.size >= 50 * 1024 * 1024) {
        throw new Error(
          "The video is 50 MB or larger. Choose a shorter clip."
        );
      }

      return file;

    }

    const capture =
      video.captureStream ||
      video.mozCaptureStream;

    if (
      !capture ||
      typeof MediaRecorder === "undefined"
    ) {
      throw new Error(
        "Your browser does not support video trimming. Please use the latest Chrome browser."
      );
    }

    // Prefer the lighter VP8 encoder on mobile devices.

    const supportedTypes = [
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm",
      "video/mp4"
    ];

    const mimeType =
      supportedTypes.find(
        type => MediaRecorder.isTypeSupported(type)
      );

    if (!mimeType) {
      throw new Error(
        "No supported video export format was found."
      );
    }

    if (
      Math.abs(video.currentTime - start) > 0.05
    ) {

      const seeked =
        waitFor(video, "seeked");

      video.currentTime = start;

      await seeked;

    }

    stream =
      capture.call(video);

    recorder =
      new MediaRecorder(
        stream,
        {
          mimeType,
          videoBitsPerSecond: 1500000,
          audioBitsPerSecond: 130000
        }
      );

    const chunks = [];

    const recording =
      new Promise((resolve, reject) => {

        recorder.ondataavailable = event => {

          if (
            event.data &&
            event.data.size
          ) {
            chunks.push(event.data);
          }

        };

        recorder.onerror = () => {
          reject(
            new Error("Video export failed.")
          );
        };

        recorder.onstop = resolve;

      });

     // Start playback and recording together.

     const playbackPromise = video.play();

     recorder.start();

     await playbackPromise;

    await new Promise((resolve, reject) => {

      const startedAt =
        performance.now();

      const check = () => {

        if (
          video.currentTime >= actualEnd ||
          video.ended
        ) {
          return resolve();
        }

        if (
          performance.now() - startedAt >
          (actualDuration + 10) * 1000
        ) {
          return reject(
            new Error("Video trimming timed out.")
          );
        }

        requestAnimationFrame(check);

      };

      requestAnimationFrame(check);

    });

    video.pause();

    if (recorder.state !== "inactive") {
      recorder.stop();
    }

    await recording;

    const outputType =
      (recorder.mimeType || mimeType)
        .split(";")[0];

    const blob =
      new Blob(
        chunks,
        { type: outputType }
      );

    if (!blob.size) {
      throw new Error(
        "The trimmed video is empty."
      );
    }

    if (blob.size >= 50 * 1024 * 1024) {
      throw new Error(
        "The trimmed video is still 50 MB or larger. Choose a shorter clip."
      );
    }

    const extension =
      outputType === "video/mp4"
        ? "mp4"
        : "webm";

    const baseName =
      (file.name || "simpochat-video")
        .replace(/\.[^.]+$/, "");

    return new File(
      [blob],
      baseName + "-trimmed." + extension,
      { type: outputType }
    );

  } finally {

    if (
      recorder &&
      recorder.state !== "inactive"
    ) {
      recorder.stop();
    }

    if (stream) {
      stream.getTracks().forEach(
        track => track.stop()
      );
    }

    video.pause();
    video.removeAttribute("src");
    video.load();

    URL.revokeObjectURL(objectUrl);

  }

}


/* =========================================================
   SIMPOCHAT — COMPRESS VIDEO FOR POSTS ONLY
   ========================================================= */

async function compressSimpoChatPostVideoFile(
  file,
  startSeconds,
  durationSeconds
) {
  if (!file || !file.type.startsWith("video/")) {
    throw new Error("A valid video file is required.");
  }

  const start = Math.max(0, Number(startSeconds) || 0);
  const requestedDuration = Math.min(
    MAX_VIDEO_SECONDS,
    Math.max(0.25, Number(durationSeconds) || 0)
  );

  const video = document.createElement("video");
  const objectUrl = URL.createObjectURL(file);

  let audioContext = null;
  let audioSource = null;
  let audioDestination = null;
  let outputStream = null;
  let recorder = null;
  let animationFrame = null;
  let videoFrameCallback = null;
  let safetyTimer = null;
  let finished = false;

  video.preload = "auto";
  video.muted = false;
  video.playsInline = true;
  video.src = objectUrl;

  const waitFor = (target, eventName) =>
    new Promise((resolve, reject) => {
      target.addEventListener(eventName, resolve, { once: true });
      target.addEventListener(
        "error",
        () => reject(new Error("Unable to read this video.")),
        { once: true }
      );
    });

  try {
    if (video.readyState < 1) {
      await waitFor(video, "loadedmetadata");
    }

    const sourceDuration = Number(video.duration) || 0;
    const end = Math.min(
      sourceDuration || start + requestedDuration,
      start + requestedDuration
    );
    const clipDuration = end - start;

    if (!Number.isFinite(clipDuration) || clipDuration <= 0) {
      throw new Error("Choose a valid video clip.");
    }

        // Compressed videos must stay below 48 MB to leave upload headroom.
    const maxOutputBytes = 48 * 1024 * 1024;

    const originalType = String(file.type || "")
      .split(";")[0]
      .trim();

    const canKeepOriginal = [
      "video/mp4",
      "video/webm",
      "video/quicktime"
    ].includes(originalType);

    // Upload supported original videos unchanged when they are within 50 MB.
    // The viewer will still play only the selected section.
    if (
      file.size <= 50 * 1024 * 1024 &&
      canKeepOriginal
    ) {
      return file;
    }

    if (typeof MediaRecorder === "undefined") {
      throw new Error(
        "Video compression is not supported by this browser. Please use Chrome."
      );
    }

    if (
      typeof HTMLCanvasElement.prototype.captureStream !== "function"
    ) {
      throw new Error("Your browser does not support video compression.");
    }

    if (Math.abs(video.currentTime - start) > 0.05) {
      const seeked = waitFor(video, "seeked");
      video.currentTime = start;
      await seeked;
    }

    if (video.readyState < 2) {
      await waitFor(video, "loadeddata");
    }

    if (!video.videoWidth || !video.videoHeight) {
      throw new Error("The selected video has no readable picture.");
    }

    // Resize to at most 720p without changing the original aspect ratio.
    const scale = Math.min(
      1,
      1280 / video.videoWidth,
      720 / video.videoHeight
    );

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      throw new Error("Unable to prepare the video for compression.");
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Record the resized picture and route audio through Web Audio.
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) {
      throw new Error("Audio processing is not supported by this browser.");
    }

    audioContext = new AudioContextClass();

    audioSource = audioContext.createMediaElementSource(video);
    audioDestination = audioContext.createMediaStreamDestination();

    audioSource.connect(audioDestination);

    await audioContext.resume();

    const canvasStream = canvas.captureStream(30);
    const videoTrack = canvasStream.getVideoTracks()[0];
    const audioTracks = audioDestination.stream.getAudioTracks();

    if (!videoTrack) {
      throw new Error("Unable to prepare the video track.");
    }

    outputStream = new MediaStream([
      videoTrack,
      ...audioTracks
    ]);

    const supportedTypes = [
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm",
      "video/mp4"
    ];

    const mimeType = supportedTypes.find(type =>
      MediaRecorder.isTypeSupported(type)
    );

    if (!mimeType) {
      throw new Error("No supported video compression format was found.");
    }

    // Adapt quality to the original bitrate to avoid enlarging low-bitrate clips.
    // A 15-second high-quality clip should generally be around 10–12 MB.
    const sourceBitrate = file.size * 8 /
      Math.max(sourceDuration, clipDuration);

    const videoBitsPerSecond = Math.max(
      250000,
      Math.min(6000000, Math.floor(sourceBitrate * 0.82) - 128000)
    );

    recorder = new MediaRecorder(outputStream, {
      mimeType,
      videoBitsPerSecond,
      audioBitsPerSecond: 128000
    });

    const chunks = [];

    const recording = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => {
        if (event.data && event.data.size) chunks.push(event.data);
      };

      recorder.onerror = () => {
        reject(new Error("Video compression failed. Please try again."));
      };

      recorder.onstop = resolve;
    });

    const stopRecording = () => {
      if (finished) return;

      finished = true;
      video.pause();

      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
    };

    const drawNextFrame = () => {
      if (finished) return;

      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      if (video.ended || video.currentTime >= end - 0.02) {
        stopRecording();
        return;
      }

      if (typeof video.requestVideoFrameCallback === "function") {
        videoFrameCallback =
          video.requestVideoFrameCallback(drawNextFrame);
      } else {
        animationFrame = requestAnimationFrame(() => {
          animationFrame = null;
          drawNextFrame();
        });
      }
    };

    recorder.start(250);
    await video.play();

    // Follow decoded frames instead of repeatedly recording the same frame.
    drawNextFrame();

    // Safety stop if the browser stops delivering frame callbacks.
    safetyTimer = setTimeout(
      stopRecording,
      Math.ceil(clipDuration * 1000) + 3000
    );

    await recording;

    const outputType = (recorder.mimeType || mimeType).split(";")[0];
    const blob = new Blob(chunks, { type: outputType });

    if (!blob.size) {
      throw new Error("The compressed video is empty.");
    }

    if (blob.size > maxOutputBytes) {
      throw new Error(
        "This video could not be reduced below 48 MB. Please choose a shorter clip or lower quality."
      );
    }


// Verify that the compressed video can be decoded before upload.
const testUrl = URL.createObjectURL(blob);
const testVideo = document.createElement("video");

testVideo.preload = "auto";
testVideo.muted = true;
testVideo.playsInline = true;
testVideo.src = testUrl;

try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(
        "Compressed video validation timed out. Please try again."
      ));
    }, 10000);

    testVideo.oncanplay = () => {
      clearTimeout(timeout);

      if (
        !testVideo.videoWidth ||
        !testVideo.videoHeight ||
        !Number.isFinite(testVideo.duration) ||
        testVideo.duration <= 0
      ) {
        reject(new Error(
          "The compressed video is damaged. Please try another video."
        ));
        return;
      }

      resolve();
    };

    testVideo.onerror = () => {
      clearTimeout(timeout);
      reject(new Error(
        "The compressed video cannot be played. Please try again."
      ));
    };

    testVideo.load();
  });

  // Verify that the complete compressed video plays.
  const playbackCheck = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(
        "The compressed video froze or failed to finish. Please try again."
      ));
    }, Math.max(15000, (testVideo.duration + 5) * 1000));

    testVideo.addEventListener("ended", () => {
      clearTimeout(timeout);
      resolve();
    }, { once: true });

    testVideo.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error(
        "The compressed video failed during playback."
      ));
    }, { once: true });
  });

  await testVideo.play();
  await playbackCheck;

} finally {
  testVideo.pause();
  testVideo.removeAttribute("src");
  testVideo.load();
  URL.revokeObjectURL(testUrl);
}


    const extension = outputType === "video/mp4" ? "mp4" : "webm";
    const baseName = (file.name || "simpochat-video")
      .replace(/\.[^.]+$/, "");

    return new File(
      [blob],
      baseName + "-compressed." + extension,
      {
        type: outputType,
        lastModified: Date.now()
      }
    );

  } finally {
    finished = true;

    if (safetyTimer) clearTimeout(safetyTimer);
    if (animationFrame) cancelAnimationFrame(animationFrame);

    if (
      videoFrameCallback !== null &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      video.cancelVideoFrameCallback(videoFrameCallback);
    }

    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }

     if (audioSource) {
        try {
           audioSource.disconnect();
        } catch (error) {}
     }

     if (audioDestination) {
        audioDestination.stream
           .getTracks()
           .forEach(track => track.stop());
     }

     if (audioContext && audioContext.state !== "closed") {
        await audioContext.close();
     }

    if (outputStream) {
       outputStream.getTracks().forEach(track => track.stop());
    }

    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}


async function uploadSimpoChatPostMedia(
  file,
  groupIds,
  onProgress = null
) {
  let uploadStage = "Preparing file";

  const uploadFile = file?.type?.startsWith("image/")
    ? await simpoPrepareImageFile(file)
    : file;

  if (!(uploadFile instanceof Blob)) {
    throw new Error("The selected media file is invalid.");
  }

  const uploadContentType =
    String(uploadFile.type || "")
      .split(";")[0]
      .trim();

  uploadStage = "Requesting signed upload URL";

  const prepared = await simpoChatPostRequest(
    "create_post_upload",
    {
      group_ids: groupIds,
      content_type: uploadContentType,
      file_size: uploadFile.size
    }
  );

  if (!prepared.path || !prepared.token || !prepared.signed_url) {
    throw new Error(
      "Supabase did not return a valid signed upload token."
    );
  }

  const uploadUrl = prepared.signed_url;

  if (
    typeof uploadUrl !== "string" ||
    !uploadUrl.startsWith(
      "https://uaxxzgkvjzemsevuzlcw.supabase.co/"
    )
  ) {
    throw new Error("Supabase returned an invalid upload URL.");
  }

  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const startedAt = Date.now();

    let settled = false;

    function fail(message) {
      if (settled) return;

      settled = true;

      reject(
        new Error(
          `${message} [Stage: ${uploadStage}]`
        )
      );
    }

    xhr.open("PUT", uploadUrl, true);

    xhr.setRequestHeader(
      "Content-Type",
      uploadContentType
    );

    xhr.upload.addEventListener("loadstart", () => {
      uploadStage = "Sending video";
      console.info(
        "SimpoChat upload started:",
        {
          size: uploadFile.size,
          type: uploadContentType,
          online: navigator.onLine
        }
      );
    });

    xhr.upload.addEventListener("progress", event => {
      if (
        event.lengthComputable &&
        typeof onProgress === "function"
      ) {
        const percent = Math.round(
          (event.loaded / event.total) * 100
        );

        onProgress(percent);
      }
    });

    xhr.upload.addEventListener("error", () => {
      fail(
        "The browser could not send the media file."
      );
    });

    xhr.upload.addEventListener("abort", () => {
      fail("The media upload was aborted.");
    });

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        uploadStage = "Upload completed";

        console.info(
          "SimpoChat upload completed:",
          {
            status: xhr.status,
            durationMs: Date.now() - startedAt
          }
        );

        if (!settled) {
          settled = true;
          resolve();
        }

      } else {
        fail(
          `Supabase rejected the upload (HTTP ${xhr.status}): ` +
          (xhr.responseText || "No response details.")
        );
      }
    };

    xhr.onerror = () => {
      fail(
        `Network error (HTTP ${xhr.status}, readyState ${xhr.readyState}, ` +
        `online ${navigator.onLine}).`
      );
    };

    xhr.ontimeout = () => {
      fail("The media upload timed out.");
    };

    xhr.onabort = () => {
      fail("The media upload was cancelled.");
    };

    uploadStage = "Starting browser upload";

    console.info(
      "SimpoChat is sending upload request:",
      {
        size: uploadFile.size,
        type: uploadContentType,
        online: navigator.onLine
      }
    );

    xhr.send(uploadFile);
  });

  if (!prepared.public_url) {
    throw new Error(
      "The upload succeeded, but Supabase did not return the media URL."
    );
  }

  return prepared.public_url;
}


async function saveSimpoChatPostToSupabase(postData) {
  const data = await simpoChatPostRequest(
    "create_post",
    postData
  );

  if (!data.post) {
    throw new Error(
      "Supabase did not return the saved post."
    );
  }

  return normalizeSupabasePost(data.post);
}


/* =========================================================
   SIMPOCHAT — PROCESS ONE BACKGROUND POST
   ========================================================= */

async function simpoProcessPendingPostNow(postId) {

  const post = simpoFindPendingPost(postId);

  if (
    !post ||
    post.status === "uploading" ||
    pendingPostWorkerActive
  ) {
    return false;
  }

  pendingPostWorkerActive = true;

  post.status = "uploading";
  post.error = "";

  try {

    await simpoSaveQueuedPost(post);

    if (state.screen === "posts") {
      renderPosts();
    }

    let postData = null;


    /* VIDEO POST */

    if (post.type === "video") {

      const item = post.files?.[0];

      if (!item?.file) {
        throw new Error("The video file is missing.");
      }

      const start = Number(item.start || 0);

      const originalDuration =
        Number(item.duration || 0);

      const length = Math.min(
        MAX_VIDEO_SECONDS,
        Number(item.length || 0)
      );

      const end = Math.min(
        originalDuration || length,
        start + length
      );

      const duration = end - start;

      if (duration <= 0) {
        throw new Error("The video trim range is invalid.");
      }

      // Compress only when the original cannot be uploaded unchanged.
      const compressedFile =
        await compressSimpoChatPostVideoFile(
          item.file,
          start,
          duration
        );

      const wasCompressed = compressedFile !== item.file;


      // Upload the original or compressed video with live progress.
      const mediaUrl =
        await uploadSimpoChatPostMedia(
          compressedFile,
          post.groupIds,
          percent => {
            const pendingCard =
              [...document.querySelectorAll("[data-pending-post-id]")]
                .find(card =>
                  card.dataset.pendingPostId === String(post.id)
                );

            const status =
              pendingCard?.querySelector(".pending-post-status");

            if (status) {
              status.textContent = `Uploading ${percent}%`;
            }
          }
        );

      postData = {

        group_ids: [...post.groupIds],

        content_type: "video",

        text: "",

        media_url: mediaUrl,

        media_urls: [],

        duration: duration,

        metadata: {
          originalDuration: wasCompressed
            ? duration
            : originalDuration,

          trimStart: wasCompressed
            ? 0
            : start,

          trimEnd: wasCompressed
            ? duration
            : end,

          fileName: item.file.name,

          compressed: wasCompressed
        }

      };
       

    /* PHOTO COLLECTION */

    } else if (post.type === "photos") {

      const files = post.files || [];

      if (!files.length || files.length > MAX_PHOTOS_PER_POST) {
        throw new Error("The photo collection is invalid.");
      }

      const uploadedResults = await Promise.all(
        files.map(async item => {

          if (!item.file) {
            throw new Error("A photo file is missing.");
          }

          return {
            mediaUrl:
              await uploadSimpoChatPostMedia(
                item.file,
                post.groupIds
              ),

            fileName: item.file.name

          };

        })
      );

      const uploadedUrls =
        uploadedResults.map(item => item.mediaUrl);

      const uploadedNames =
        uploadedResults.map(item => item.fileName);

      postData = {

        group_ids: [...post.groupIds],

        content_type: "photos",

        text: "",

        media_url: uploadedUrls[0] || "",

        media_urls: uploadedUrls,

        duration: files.length * PHOTO_SECONDS,

        metadata: {

          fileNames: uploadedNames,

          photoDuration: PHOTO_SECONDS

        }

      };

    }


    else {
      throw new Error("Unknown post type.");
    }


    /* SAVE POST TO SUPABASE */

    await saveSimpoChatPostToSupabase(postData);


    /* REMOVE COMPLETED QUEUE ITEM */

    await simpoDeleteQueuedPost(post.id);

    pendingPostUploads =
      pendingPostUploads.filter(
        item => item.id !== post.id
      );

    simpoReleasePendingPostPreview(post);


    /* REFRESH THE POSTS PAGE */

    syncPostsFromSupabase(true)
      .then(() => {

        if (state.screen === "posts") {
          renderPosts();
        }

      })
      .catch(error => {
        console.error(
          "Posted successfully, but refresh failed:",
          error
        );
      });

    return true;

  } catch (error) {

    console.error(
      "Background post upload failed:",
      error
    );

    post.status = "failed";

    post.error =
      error.message ||
      "Upload failed. Please try again.";

    try {
      await simpoSaveQueuedPost(post);
    } catch (storageError) {
      console.error(
        "Could not save failed post:",
        storageError
      );
    }

    if (state.screen === "posts") {
      renderPosts();
    }

    return false;

  } finally {

    pendingPostWorkerActive = false;

  }

}

function simpoProcessPendingPost(postId) {

  const task =
    pendingPostWorkerQueue.then(() =>
      simpoProcessPendingPostNow(postId)
    );

  pendingPostWorkerQueue =
    task.catch(error => {

      console.error(
        "Pending post queue error:",
        error
      );

      return false;

    });

  return task;

}

/* ---------------------------------------------------------
   POSTS PAGE
   --------------------------------------------------------- */

function renderPosts() {


  if (
    !postsSyncInFlight &&
    Date.now() - postsLastSyncedAt >= 30000
  ) {
    const postsScreen = document.querySelector("#screen");

    const previousScrollTop =
      postsScreen ? postsScreen.scrollTop : 0;

    const previousWindowScrollY =
      window.scrollY;

    syncPostsFromSupabase()
      .then(() => {
        if (state.screen !== "posts") {
          return;
        }

        renderPosts();

        requestAnimationFrame(() => {
          if (state.screen !== "posts") {
            return;
          }

          const currentPostsScreen =
            document.querySelector("#screen");

          if (currentPostsScreen) {
            currentPostsScreen.scrollTop =
              previousScrollTop;
          }

          window.scrollTo(
            0,
            previousWindowScrollY
          );
        });
      })
      .catch(error => {
        console.error(
          "SimpoChat posts sync failed:",
          error
        );
      });
  }


  setHeader(
    "Posts",
    "Video updates from your groups"
  );


  const groups =
    state.groups.filter(
      group => !isArchived(group.id)
    );


  const activeFilter =
    state.postFilter || "all";


  const visiblePosts =
    getVisiblePosts(
      activeFilter
    );


  /* PENDING UPLOADS */

  const visiblePendingPosts =
    pendingPostQueueReady
      ? pendingPostUploads.filter(post => {

          const postGroupIds =
            Array.isArray(post.groupIds)
              ? post.groupIds
              : [];

          if (activeFilter === "all") {
            return postGroupIds.some(
              id => getGroup(id)
            );
          }

          return postGroupIds.includes(
            activeFilter
          ) && Boolean(getGroup(activeFilter));

        })
      : [];


  const hasPosts =
    visiblePendingPosts.length > 0 ||
    visiblePosts.length > 0;


  screen.innerHTML = `

    <div class="posts-page">


${
  !state.currentUser?.locationName ||
  !state.currentUser?.timezone
    ? `
      <section class="settings-section"
        style="margin-bottom:15px;">

        <strong>Set your location to start posting</strong>

        <p class="section-note">
          Select your location to activate your personal
          10-post daily allowance.
        </p>

        <button
          type="button"
          class="primary-btn"
          data-action="settings">
          Go to Settings
        </button>

      </section>
    `
    : ""
}


      <div class="post-filter-wrap">

        <div class="post-filter">

          <button
            class="
              filter-btn
              ${
                activeFilter === "all"
                  ? "active"
                  : ""
              }
            "
            data-post-filter="all"
          >
            All
          </button>

          ${
            groups
              .map(
                group => `

                  <button
                    class="
                      filter-btn
                      ${
                        activeFilter === group.id
                          ? "active"
                          : ""
                      }
                    "
                    data-post-filter="${esc(
                      group.id
                    )}"
                  >
                    ${esc(group.name)}
                  </button>

                `
              )
              .join("")
          }

        </div>

      </div>


      ${
        hasPosts
          ? `

            <div class="post-grid">

              ${visiblePendingPosts
                .map(post =>
                  renderPendingPostCard(post)
                )
                .join("")}

              ${visiblePosts
                .map(post =>
                  renderPostCard(post)
                )
                .join("")}

            </div>

          `
          : `

            <div class="empty">

              <div class="empty-icon">
                ▣
              </div>

              <h3>
                No posts here
              </h3>

              <p>
                Video posts from this selection
                will appear here.
              </p>

            </div>

          `
      }

    </div>

  `;


  /* POST FILTER BUTTONS */

  document
    .querySelectorAll(
      "[data-post-filter]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          state.postFilter =
            button.dataset.postFilter;

          saveState();

          renderPosts();

        }
      );

    });

}


/* ---------------------------------------------------------
   PENDING POST CARD
   --------------------------------------------------------- */

function renderPendingPostCard(post) {

  const postGroups =
    (post.groupIds || [])
      .map(id => getGroup(id))
      .filter(Boolean);

  if (!postGroups.length) {
    return "";
  }

  const groupNames =
    postGroups
      .map(group => group.name)
      .join(" · ");

  let mediaMarkup = "";

  if (post.type === "video" && post.previewUrl) {

    mediaMarkup = `
      <video
        class="post-card-media"
        src="${esc(post.previewUrl)}"
        muted
        playsinline
        preload="metadata"
      ></video>
    `;

  } else if (
    post.type === "photos" &&
    post.previewUrl
  ) {

    mediaMarkup = `
      <img
        class="post-card-media"
        src="${esc(post.previewUrl)}"
        alt="Pending photo post"
      >
    `;

  } else {

    mediaMarkup = `
      <span class="post-video-thumb">
        ▣
      </span>
    `;

  }

  const statusText =
    post.status === "uploading"
      ? "Uploading…"
      : post.status === "failed"
        ? "Couldn't send"
        : "Waiting to upload";

  const failedClass =
    post.status === "failed"
      ? "pending-post-failed"
      : "";

  return `

    <div
      class="post-card pending-post-card ${failedClass}"
      data-pending-post-id="${esc(post.id)}"
      data-pending-status="${esc(post.status)}"
    >

      <span class="post-card-media-wrap">

        ${mediaMarkup}

        <span class="pending-post-status">
          ${statusText}
        </span>

        <span class="pending-post-actions">

          <button
            type="button"
            data-pending-action="retry"
            data-pending-post-id="${esc(post.id)}"
            aria-label="Retry upload"
            title="Retry"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M20 7v5h-5M4 17v-5h5M5.6 9a7 7 0 0 1 11.8-2L20 12M4 12l2.6 5a7 7 0 0 0 11.8-2"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <button
            type="button"
            data-pending-action="delete"
            data-pending-post-id="${esc(post.id)}"
            aria-label="Delete pending post"
            title="Delete"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M4 7h16M10 11v6M14 11v6M5 7l1 14h12l1-14M9 7V4h6v3"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

        </span>

      </span>

      <span class="post-card-info">

        <span class="post-creator">
          <span>
            ${post.type === "video" ? "Video" : "Photos"}
          </span>
        </span>

        <span class="post-group">
          ${esc(groupNames)}
        </span>

      </span>

    </div>

  `;

}


/* ---------------------------------------------------------
   SIMPOCHAT — FAILED POST LONG-PRESS ACTIONS
   --------------------------------------------------------- */

let pendingPostLongPressTimer = null;

let pendingPostLongPressCard = null;


/* Start long-press */

document.addEventListener(
  "pointerdown",
  event => {

    if (
      event.button !== undefined &&
      event.button !== 0
    ) {
      return;
    }

    if (
      event.target.closest(
        "[data-pending-action]"
      )
    ) {
      return;
    }

    const card =
      event.target.closest(
        '.pending-post-card[data-pending-status="failed"]'
      );

    if (!card) return;

    clearTimeout(
      pendingPostLongPressTimer
    );

    pendingPostLongPressCard = card;

    pendingPostLongPressTimer =
      setTimeout(() => {

        if (
          pendingPostLongPressCard === card &&
          card.isConnected
        ) {

          card.classList.add(
            "pending-post-actions-visible"
          );

        }

      }, 550);

  }
);


/* Cancel long-press */

function simpoCancelPendingPostLongPress() {

  clearTimeout(
    pendingPostLongPressTimer
  );

  pendingPostLongPressTimer = null;

  pendingPostLongPressCard = null;

}


document.addEventListener(
  "pointerup",
  simpoCancelPendingPostLongPress
);

document.addEventListener(
  "pointercancel",
  simpoCancelPendingPostLongPress
);


/* Prevent the browser's normal long-press menu */

document.addEventListener(
  "contextmenu",
  event => {

    if (
      event.target.closest(
        ".pending-post-card"
      )
    ) {
      event.preventDefault();
    }

  }
);


/* Retry or delete one specific failed post */

document.addEventListener(
  "click",
  async event => {

    const button =
      event.target.closest(
        "[data-pending-action]"
      );

    if (!button) return;

    event.preventDefault();
    event.stopPropagation();

    const postId =
      button.dataset.pendingPostId;

    const action =
      button.dataset.pendingAction;

    const post =
      simpoFindPendingPost(postId);

    if (
      !post ||
      post.status !== "failed"
    ) {
      return;
    }


    /* RETRY THIS POST ONLY */

    if (action === "retry") {

      await simpoProcessPendingPost(postId);

      return;

    }


    /* DELETE THIS PENDING POST */

    if (action === "delete") {

      try {

        await simpoDeleteQueuedPost(postId);

        pendingPostUploads =
          pendingPostUploads.filter(
            item => item.id !== postId
          );

        simpoReleasePendingPostPreview(post);

        renderPosts();

      } catch (error) {

        console.error(
          "Could not delete pending post:",
          error
        );

      }

    }

  }
);


/* ---------------------------------------------------------
   VISIBLE POSTS
   --------------------------------------------------------- */

function getVisiblePosts(
  filter
) {

  const allPosts =
    safeArray(state.posts)
      .filter(
        post =>
          (post.type === "video" || post.type === "photos")
      );


  /*
   * Groups this viewer belongs to.
   *
   * In the current prototype,
   * every group in state.groups
   * represents a group the user
   * belongs to.
   */

  const viewerGroupIds =
    state.groups.map(
      group =>
        group.id
    );


  /*
   * First determine which posts
   * this viewer is allowed to see.
   */

  const allowedPosts =
    allPosts.filter(
      post => {

        /*
         * New post format:
         *
         * groupIds: ["business", "tech"]
         */

        if (
          Array.isArray(
            post.groupIds
          )
        ) {

          return post.groupIds.some(
            groupId =>
              viewerGroupIds.includes(
                groupId
              )
          );

        }


        /*
         * Backward compatibility
         * for older prototype posts.
         */

        if (post.groupId) {

          return viewerGroupIds.includes(
            post.groupId
          );

        }


        return false;

      }
    );


  /*
   * ALL means:
   *
   * Show every post this viewer
   * is allowed to see.
   */

  if (
    filter === "all"
  ) {

    return allowedPosts;

  }


  /*
   * Specific group filter:
   *
   * The viewer must belong to
   * that group AND the creator
   * must have selected that group.
   */

  if (
    !viewerGroupIds.includes(
      filter
    )
  ) {

    return [];

  }


  return allowedPosts.filter(
    post => {

      if (
        Array.isArray(
          post.groupIds
        )
      ) {

        return post.groupIds.includes(
          filter
        );

      }


      /*
       * Backward compatibility.
       */

      return (
        post.groupId ===
        filter
      );

    }
  );

}


/* ---------------------------------------------------------
   FIND POST AUTHOR PROFILE
   --------------------------------------------------------- */

function getPostAuthorProfile(post, group) {
  const authorName = String(post?.author || "").trim();

  if (!authorName) {
    return null;
  }

  // Use the current user's saved profile when applicable.
  if (
    state.currentUser?.name?.trim().toLowerCase() ===
    authorName.toLowerCase()
  ) {
    return state.currentUser;
  }

  // Prefer the author in the post's group.
  const groupMember = safeArray(group?.members).find(
    member =>
      member.name?.trim().toLowerCase() ===
      authorName.toLowerCase()
  );

  if (groupMember) {
    return groupMember;
  }

  // Fallback: search other groups for the same member.
  const otherMember = safeArray(state.groups)
    .flatMap(item => safeArray(item.members))
    .find(
      member =>
        member.name?.trim().toLowerCase() ===
        authorName.toLowerCase()
    );

  return otherMember || {
    name: authorName,
    avatar: authorName.charAt(0).toUpperCase(),
    hue: group?.hue || 210
  };
}


/* ---------------------------------------------------------
   POST CARD
   --------------------------------------------------------- */

function renderPostCard(post) {
  const postGroupIds =
    Array.isArray(post.groupIds)
      ? post.groupIds
      : post.groupId
        ? [post.groupId]
        : [];

  const postGroups =
    postGroupIds
      .map(id => getGroup(id))
      .filter(Boolean);

  const group = postGroups[0];

  if (!group) {
    return "";
  }

  const groupNames =
    postGroups
      .map(item => item.name)
      .join(" · ");

  let mediaMarkup = "";

  if (post.type === "video" && post.mediaUrl) {
    mediaMarkup = `
      <video
        class="post-card-media"
        src="${esc(post.mediaUrl)}"
        muted
        playsinline
        preload="metadata"
      ></video>
    `;
  } else if (
    post.type === "photos" &&
    Array.isArray(post.photos) &&
    post.photos.length
  ) {
    mediaMarkup = `
      <img
        class="post-card-media"
        src="${esc(post.photos[0].mediaUrl)}"
        alt="Photo post"
        loading="lazy"
      >
    `;
  } else if (
    (post.type === "photo" || post.type === "image") &&
    post.mediaUrl
  ) {
    mediaMarkup = `
      <img
        class="post-card-media"
        src="${esc(post.mediaUrl)}"
        alt="Photo post"
        loading="lazy"
      >
    `;
  } else {
    mediaMarkup = `
      <span
        class="post-video-thumb"
        style="--h:${group.hue}"
      >
        <span class="post-video-symbol">▷</span>
      </span>
    `;
  }

  return `
    <button
      class="post-card"
      data-post-id="${esc(post.id)}"
      type="button"
    >
      <span class="post-card-media-wrap">
        ${mediaMarkup}

        ${
          post.type === "video"
            ? `<span class="post-video-symbol">▷</span>`
            : ""
        }
      </span>

      <span class="post-card-info">
        <span class="post-creator">
          ${renderUserAvatar(
            getPostAuthorProfile(post, group),
            "member-avatar tiny"
          )}

          <span>${esc(post.author || "Member")}</span>
        </span>

        <span class="post-group">
          ${esc(groupNames)}
        </span>
      </span>
    </button>
  `;
}


/* ---------------------------------------------------------
   OPEN POST
   --------------------------------------------------------- */

function openPost(
  postId
) {

  const post =
    state.posts.find(
      item =>
        item.id === postId
    );


  if (!post) {
    return;
  }


  const postGroupIds =
    Array.isArray(post.groupIds)
      ? post.groupIds
      : post.groupId
        ? [post.groupId]
        : [];

  const group =
    getGroup(postGroupIds[0]);

  if (!group) {
    console.error(
      "Cannot open post: its group was not found.",
      post.id,
      postGroupIds
    );

    return;
  }


  /*
   * Increase views when opened.
   */

  post.views =
    Number(post.views || 0) + 1;


  saveState();


  modalRoot.innerHTML = `

    <div
      class="post-viewer-backdrop"
      data-close
    >

      <div
        class="post-viewer"
        data-stop-close
      >


        <!-- VIEWER HEADER -->

        <div class="post-viewer-header">

          <button
            class="icon-btn"
            data-close
            aria-label="Close post"
          >
            ×
          </button>


          <div class="post-viewer-user">

            ${renderUserAvatar(
               getPostAuthorProfile(post, group),
               "member-avatar"
            )}


            <div>

              <strong>
                ${esc(post.author)}
              </strong>

              <span>
                ${esc(group.name)}
              </span>

            </div>

          </div>


          <div class="post-viewer-spacer">
          </div>

        </div>



                <!-- POST MEDIA -->

        <div class="post-viewer-video">

          ${
            post.type === "video" && post.mediaUrl
              ? `
                <div class="simpo-video-player">

                  <video
                    class="post-viewer-real-media"
                    crossorigin="anonymous"
                    src="${esc(post.mediaUrl)}"
                    autoplay
                    playsinline
                    preload="metadata"
                  ></video>

                  <div class="simpo-video-controls">

                    <button
                      type="button"
                      class="simpo-video-play"
                      data-simpo-video-play
                      aria-label="Pause video"
                    >Ⅱ</button>

                    <div class="simpo-video-timeline">

                      <input
                        type="range"
                        class="simpo-video-progress"
                        data-simpo-video-progress
                        min="0"
                        max="15"
                        step="0.05"
                        value="0"
                        aria-label="Video position"
                      >

                      <div class="simpo-video-time">
                        <span data-simpo-video-current>0:00</span>
                        <span data-simpo-video-duration>0:15</span>
                      </div>

                    </div>

                    <button
                      type="button"
                      class="simpo-video-download"
                      data-simpo-video-download
                      aria-label="Download selected clip"
                    >↓</button>

                  </div>

                  <div
                    class="simpo-video-download-status"
                    data-simpo-video-status
                    aria-live="polite"
                  ></div>

                </div>
              `
              : post.type === "photos" &&
                Array.isArray(post.photos) &&
                post.photos.length
                  ? `
                    <div class="post-photo-collection">
                    ${
                       post.photos.slice(0, 5).map((photo, index) => `
                       <img
                       class="post-viewer-real-media"
                       src="${esc(photo.mediaUrl)}"
                       alt="Photo ${index + 1}"
                       loading="${index === 0 ? "eager" : "lazy"}"
                       >
                       `).join("")
                    }
                    </div>

                    ${
                       post.photos.length > 1
                       ? `
                       <div
                       class="post-photo-dots"
                       aria-label="Photo carousel position"
                       >
                       ${
                          post.photos.slice(0, 5).map((photo, index) => `

                          <span
                          class="post-photo-dot${index === 0 ? " active" : ""}"
                          data-photo-dot="${index}"
                          ></span>
                          `).join("")
                       }
                       </div>
                       `
                       : ""
                    }
                  `
                  : (
                      post.type === "photo" ||
                      post.type === "image"
                    ) && post.mediaUrl
                      ? `
                        <img
                          class="post-viewer-real-media"
                          src="${esc(post.mediaUrl)}"
                          alt="Post photo"
                        >
                      `
                      : `
                        <div class="post-video-placeholder">
                          Media is unavailable for this post.
                        </div>
                      `
          }

        </div>


        <!-- POST DETAILS -->

        <div class="post-viewer-details">

          <div class="post-stats">

            <span>
              ${Number(post.views || 0)}
              views
            </span>

            <button
              data-post-reaction="${esc(
                post.id
              )}"
            >
              ♡
              ${Number(
                post.reactions || 0
              )}
            </button>

            <button
              data-post-comments="${esc(
                post.id
              )}"
            >
              ◌
              ${Number(
                post.comments || 0
              )}
            </button>

          </div>


          <div class="post-action-row">

            <button
              class="secondary-btn"
              data-post-reaction="${esc(
                post.id
              )}"
            >
              React
            </button>


            <button
              class="secondary-btn"
              data-post-comments="${esc(
                post.id
              )}"
            >
              Comments
            </button>

          </div>

        </div>

      </div>

    </div>

  `;
   
   // Keep video playback inside the selected trim range
// and connect the custom controls and clip download.

const postVideo =
  modalRoot.querySelector(
    ".simpo-video-player .post-viewer-real-media"
  );

if (post.type === "video" && postVideo) {

  const playButton =
    modalRoot.querySelector(
      "[data-simpo-video-play]"
    );

  const progress =
    modalRoot.querySelector(
      "[data-simpo-video-progress]"
    );

  const currentTimeLabel =
    modalRoot.querySelector(
      "[data-simpo-video-current]"
    );

  const durationLabel =
    modalRoot.querySelector(
      "[data-simpo-video-duration]"
    );

  const downloadButton =
    modalRoot.querySelector(
      "[data-simpo-video-download]"
    );

  const downloadStatus =
    modalRoot.querySelector(
      "[data-simpo-video-status]"
    );

  let clipStart = Math.max(
    0,
    Number(post.trimStart || 0)
  );

  let clipEnd = Number(post.trimEnd || 0);

  if (
    !Number.isFinite(clipEnd) ||
    clipEnd <= clipStart
  ) {
    clipEnd =
      clipStart + Number(post.duration || 15);
  }

  let clipInitialized = false;
  let correctingSeek = false;
  let clipFinished = false;
  let downloadInProgress = false;

  const formatVideoTime = seconds => {

    const safeSeconds =
      Math.max(0, Math.floor(seconds || 0));

    const minutes =
      Math.floor(safeSeconds / 60);

    const remaining =
      safeSeconds % 60;

    return (
      minutes +
      ":" +
      String(remaining).padStart(2, "0")
    );

  };

  const clipDuration = () => {

    return Math.max(
      0,
      Math.min(
        15,
        clipEnd - clipStart
      )
    );

  };

  const updatePlayButton = () => {

    if (!playButton) return;

    playButton.textContent =
      postVideo.paused ? "▶" : "Ⅱ";

    playButton.setAttribute(
      "aria-label",
      postVideo.paused
        ? "Play video"
        : "Pause video"
    );

  };

  const updateProgress = () => {

    const elapsed =
      Math.max(
        0,
        Math.min(
          clipDuration(),
          postVideo.currentTime - clipStart
        )
      );

    if (progress) {
      progress.value = elapsed;
    }

    if (currentTimeLabel) {
      currentTimeLabel.textContent =
        formatVideoTime(elapsed);
    }

    if (durationLabel) {
      durationLabel.textContent =
        formatVideoTime(clipDuration());
    }

  };

  postVideo.addEventListener(
    "loadedmetadata",
    () => {

      const mediaDuration =
        Number(postVideo.duration || 0);

      clipStart = Math.min(
        clipStart,
        mediaDuration
      );

      clipEnd = Math.min(
        clipEnd,
        clipStart + 15,
        mediaDuration
      );

      if (clipEnd <= clipStart) {
        clipStart = 0;
        clipEnd = Math.min(15, mediaDuration);
      }

      if (progress) {
        progress.min = 0;
        progress.max = clipDuration();
        progress.value = 0;
      }

      updateProgress();

      if (clipStart > 0.05) {

        postVideo.pause();

        postVideo.addEventListener(
          "seeked",
          () => {

            clipInitialized = true;

            postVideo.play().catch(() => {});

          },
          { once: true }
        );

        postVideo.currentTime = clipStart;

      } else {

        clipInitialized = true;

      }

    },
    { once: true }
  );

  postVideo.addEventListener(
    "timeupdate",
    () => {

      if (
        clipInitialized &&
        clipEnd > clipStart &&
        postVideo.currentTime >= clipEnd
      ) {

        postVideo.currentTime = clipEnd;
        postVideo.pause();
        clipFinished = true;

      }

      updateProgress();
      updatePlayButton();

    }
  );

  postVideo.addEventListener(
    "play",
    () => {

      if (clipFinished) {

        clipFinished = false;
        postVideo.currentTime = clipStart;

      }

      updatePlayButton();

    }
  );

  postVideo.addEventListener(
    "pause",
    updatePlayButton
  );

  postVideo.addEventListener(
    "seeking",
    () => {

      if (
        !clipInitialized ||
        correctingSeek
      ) return;

      if (postVideo.currentTime < clipStart) {

        correctingSeek = true;
        postVideo.currentTime = clipStart;

      } else if (
        postVideo.currentTime > clipEnd
      ) {

        correctingSeek = true;
        postVideo.currentTime = clipEnd;

      }

    }
  );

  postVideo.addEventListener(
    "seeked",
    () => {

      correctingSeek = false;
      updateProgress();

    }
  );

  // Play and pause button.
  if (playButton) {

    playButton.addEventListener(
      "click",
      () => {

        if (postVideo.paused) {

          if (clipFinished) {
            clipFinished = false;
            postVideo.currentTime = clipStart;
          }

          postVideo.play().catch(() => {});

        } else {

          postVideo.pause();

        }

      }
    );

  }

  // Allow the viewer to seek inside the selected clip.
  if (progress) {

    progress.addEventListener(
      "input",
      () => {

        const requestedTime =
          Number(progress.value || 0);

        postVideo.currentTime =
          Math.min(
            clipEnd,
            clipStart + requestedTime
          );

        updateProgress();

      }
    );

  }

  // Download only the selected clip, up to 15 seconds.
  if (downloadButton) {

    downloadButton.addEventListener(
      "click",
      async () => {

        if (downloadInProgress) return;

        const captureFunction =
          postVideo.captureStream ||
          postVideo.mozCaptureStream;

        if (
          !captureFunction ||
          typeof MediaRecorder === "undefined"
        ) {

          if (downloadStatus) {
            downloadStatus.textContent =
              "Clip download is not supported by this browser.";
          }

          return;

        }

        if (
          !clipInitialized ||
          clipDuration() <= 0
        ) {

          if (downloadStatus) {
            downloadStatus.textContent =
              "Please wait for the video to load.";
          }

          return;

        }

        downloadInProgress = true;
        downloadButton.disabled = true;

        if (downloadStatus) {
          downloadStatus.textContent =
            "Preparing your selected clip...";
        }

        let recorder = null;
        let capturedStream = null;

        try {

          postVideo.pause();

          // Move to the beginning of the selected clip.
          await new Promise(resolve => {

            if (
              Math.abs(
                postVideo.currentTime - clipStart
              ) < 0.05
            ) {
              resolve();
              return;
            }

            postVideo.addEventListener(
              "seeked",
              resolve,
              { once: true }
            );

            postVideo.currentTime = clipStart;

          });

          capturedStream =
            captureFunction.call(postVideo);

          if (
            !capturedStream ||
            capturedStream.getTracks().length === 0
          ) {
            throw new Error(
              "The browser could not capture this video."
            );
          }

          const mimeTypes = [
            "video/webm;codecs=vp9,opus",
            "video/webm;codecs=vp8,opus",
            "video/webm"
          ];

          const supportedType =
            mimeTypes.find(type =>
              MediaRecorder.isTypeSupported(type)
            );

          recorder = supportedType
            ? new MediaRecorder(
                capturedStream,
                { mimeType: supportedType }
              )
            : new MediaRecorder(capturedStream);

          const recordedChunks = [];

          recorder.addEventListener(
            "dataavailable",
            event => {

              if (
                event.data &&
                event.data.size > 0
              ) {
                recordedChunks.push(event.data);
              }

            }
          );

          recorder.addEventListener(
            "stop",
            () => {

              const outputType =
                recorder.mimeType || "video/webm";

              const clipBlob =
                new Blob(
                  recordedChunks,
                  { type: outputType }
                );

              if (!clipBlob.size) {

                if (downloadStatus) {
                  downloadStatus.textContent =
                    "The clip could not be created.";
                }

                return;

              }

              const fileUrl =
                URL.createObjectURL(clipBlob);

              const link =
                document.createElement("a");

              link.href = fileUrl;
              link.download =
                "simpochat-clip.webm";

              document.body.appendChild(link);
              link.click();
              link.remove();

              setTimeout(
                () => URL.revokeObjectURL(fileUrl),
                60000
              );

              if (downloadStatus) {
                downloadStatus.textContent =
                  "Your selected clip is ready.";
              }

            }
          );

          recorder.addEventListener(
            "error",
            () => {

              if (downloadStatus) {
                downloadStatus.textContent =
                  "Video recording failed. Please try again.";
              }

            }
          );

          // Start recording before playback.
          recorder.start(250);

          await postVideo.play();

          if (downloadStatus) {
            downloadStatus.textContent =
              "Recording your selected clip...";
          }

          // Stop recording at the selected ending.
          const stopAtClipEnd = () => {

            if (
              recorder &&
              recorder.state === "recording" &&
              postVideo.currentTime >= clipEnd
            ) {

              postVideo.pause();
              recorder.stop();

            }

          };

          postVideo.addEventListener(
            "timeupdate",
            stopAtClipEnd
          );

          recorder.addEventListener(
            "stop",
            () => {

              postVideo.removeEventListener(
                "timeupdate",
                stopAtClipEnd
              );

              if (capturedStream) {
                capturedStream
                  .getTracks()
                  .forEach(track => track.stop());
              }

              downloadInProgress = false;
              downloadButton.disabled = false;

              updateProgress();
              updatePlayButton();

            },
            { once: true }
          );

        } catch (error) {

          console.error(
            "SimpoChat clip download failed:",
            error
          );

          if (
            recorder &&
            recorder.state === "recording"
          ) {
            recorder.stop();
          }

          if (capturedStream) {
            capturedStream
              .getTracks()
              .forEach(track => track.stop());
          }

          downloadInProgress = false;
          downloadButton.disabled = false;

          if (downloadStatus) {
            downloadStatus.textContent =
              error.message ||
              "Unable to download this clip.";
          }

        }

      }
    );

  }

  updatePlayButton();
  updateProgress();

}
   
  // Keep the photo-carousel dots synchronized with swiping.
  const photoCollection =
    modalRoot.querySelector(
      ".post-photo-collection"
    );

  const photoDots =
    modalRoot.querySelectorAll(
      ".post-photo-dot"
    );

  if (photoCollection && photoDots.length) {

    photoCollection.addEventListener(
      "scroll",
      () => {

        const slideWidth =
          photoCollection.clientWidth;

        if (!slideWidth) {
          return;
        }

        const activeIndex = Math.min(
          photoDots.length - 1,
          Math.max(
            0,
            Math.round(
              photoCollection.scrollLeft /
              slideWidth
            )
          )
        );

        photoDots.forEach(
          (dot, index) => {

            dot.classList.toggle(
              "active",
              index === activeIndex
            );

          }
        );

      },
      { passive: true }
    );

  }

}


/* =========================================================
   POST CREATOR — MEDIA HELPERS
   ========================================================= */

const MAX_DAILY_POSTS = 10;
const MAX_VIDEO_SECONDS = 15;
const PHOTO_SECONDS = 3;
const MAX_PHOTOS_PER_POST =
  Math.floor(MAX_VIDEO_SECONDS / PHOTO_SECONDS);

/*
 * Runtime-only media files.
 *
 * These are temporary until Supabase Storage
 * is connected.
 */
let postDraftMedia = [];


/* ---------------------------------------------------------
   MEMBER LOCATION TIME ZONE HELPERS
   --------------------------------------------------------- */

function getZonedDateParts(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date(timestamp));

  const values = {};

  parts.forEach(part => {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  });

  return values;
}

function getLocalMidnightUtc(timestamp, timeZone, nextDay = false) {
  const local = getZonedDateParts(timestamp, timeZone);

  const target = Date.UTC(
    local.year,
    local.month - 1,
    local.day + (nextDay ? 1 : 0),
    0, 0, 0
  );

  let guess = target;

  for (let i = 0; i < 4; i++) {
    const actual = getZonedDateParts(guess, timeZone);

    const represented = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second
    );

    const difference = target - represented;

    if (!difference) break;

    guess += difference;
  }

  return guess;
}

function getLocationChangeAllowedAt() {
  const user = state.currentUser || {};

  if (!user.timezone || !user.locationUpdatedAt) {
    return 0;
  }

  return getLocalMidnightUtc(
    Date.parse(user.locationUpdatedAt),
    user.timezone,
    true
  );
}


/* ---------------------------------------------------------
   TODAY'S POST COUNT
   --------------------------------------------------------- */

function getTodayPostCount() {

  const currentUserId =
    state.currentUser?.id;

  const timeZone =
    state.currentUser?.timezone;

  if (!currentUserId || !timeZone) {
    return 0;
  }

  const nowMs = Date.now();

  const startTime = Math.max(
    getLocalMidnightUtc(nowMs, timeZone),
    Date.parse(
      state.currentUser?.locationUpdatedAt || ""
    ) || 0
  );

  return safeArray(
    state.posts
  ).filter(post => {

    const createdAt =
      Number(post.createdAt || 0);

    const authorId =
      String(post.authorId || "");

    return (
      authorId === String(currentUserId) &&
      createdAt >= startTime &&
      createdAt <= nowMs
    );

  }).length;

}


function postBelongsToGroup(post, groupId) {

  if (!post) {
    return false;
  }

  if (Array.isArray(post.groupIds)) {
    return post.groupIds.includes(groupId);
  }

  if (post.groupId) {
    return post.groupId === groupId;
  }

  return false;
}


/* ---------------------------------------------------------
   REMAINING DAILY POSTS
   --------------------------------------------------------- */

function getRemainingDailyPosts() {

  return Math.max(
    0,
    MAX_DAILY_POSTS -
      getTodayPostCount()
  );

}


/* ---------------------------------------------------------
   FORMAT SECONDS
   --------------------------------------------------------- */

function formatPostSeconds(
  seconds
) {

  const value =
    Math.max(
      0,
      Number(seconds) || 0
    );

  const minutes =
    Math.floor(
      value / 60
    );

  const remaining =
    Math.floor(
      value % 60
    );

  return `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;

}


/* ---------------------------------------------------------
   CREATE TEMPORARY OBJECT URL
   --------------------------------------------------------- */

function createPostObjectUrl(
  file
) {

  try {

    return URL.createObjectURL(
      file
    );

  } catch (error) {

    console.warn(
      "Could not create media preview URL:",
      error
    );

    return "";

  }

}


/* ---------------------------------------------------------
   RELEASE TEMPORARY URL
   --------------------------------------------------------- */

function releasePostObjectUrl(
  url
) {

  if (!url) {
    return;
  }

  try {

    URL.revokeObjectURL(
      url
    );

  } catch (error) {

    console.warn(
      "Could not release media URL:",
      error
    );

  }

}


/* ---------------------------------------------------------
   RESET POST DRAFT
   --------------------------------------------------------- */

function resetPostDraft() {

  postDraftMedia.forEach(
    item => {

      releasePostObjectUrl(
        item.url
      );

    }
  );

  postDraftMedia = [];

}


/* ---------------------------------------------------------
   CALCULATE RESULTING POSTS
   --------------------------------------------------------- */

function getDraftPostCount() {

  const videos =
    postDraftMedia.filter(
      item => item.kind === "video"
    ).length;

  const photos =
    postDraftMedia.filter(
      item => item.kind === "image"
    ).length;

  return (
    videos +
    Math.ceil(
      photos / MAX_PHOTOS_PER_POST
    )
  );

}

/* ---------------------------------------------------------
   RENDER DRAFT MEDIA PREVIEW
   --------------------------------------------------------- */

function renderPostDraftPreview() {

  const container =
    document.querySelector(
      "#postMediaPreview"
    );


  if (!container) {
    return;
  }


  if (!postDraftMedia.length) {

    container.innerHTML = `

      <div class="post-preview-empty">

        <div class="post-preview-empty-icon">
          +
        </div>

        <strong>
          Preview will appear here
        </strong>

        <span>
          Select videos or photos to begin.
        </span>

      </div>

    `;

    return;
  }


  const videos =
    postDraftMedia.filter(
      item =>
        item.kind === "video"
    );

  const photos =
    postDraftMedia.filter(
      item =>
        item.kind === "image"
    );


  let html = "";


  /*
   * VIDEO PREVIEWS
   */

  videos.forEach(
    (item, index) => {

      const actualIndex =
        postDraftMedia.indexOf(
          item
        );


      html += `

        <div
          class="post-media-editor"
          data-media-editor="${actualIndex}"
        >

          <div class="post-media-editor-head">

            <div>

              <strong>
                Video ${index + 1}
              </strong>

              <span
                data-duration-label="${actualIndex}"
              >
                Reading duration…
              </span>

            </div>

            <button
              type="button"
              class="post-remove-media"
              data-remove-media="${actualIndex}"
              aria-label="Remove video"
            >
              ×
            </button>

          </div>


          <div class="post-video-preview-wrap">

            <video
              class="post-video-preview"
              data-preview-video="${actualIndex}"
              src="${esc(item.url)}"
              controls
              playsinline
              preload="metadata"
            ></video>

          </div>


          <div class="post-trim-panel">

            <div class="post-trim-title">
              Trim this video
            </div>


            <div class="post-trim-info">

              <span>
                Start:
                <strong
                  data-start-label="${actualIndex}"
                >
                  00:00
                </strong>
              </span>

              <span>
                End:
                <strong
                  data-end-label="${actualIndex}"
                >
                  00:00
                </strong>
              </span>

              <span>
                Plays:
                <strong
                  data-length-label="${actualIndex}"
                >
                  00:00
                </strong>
              </span>

            </div>


            <label class="post-range-row">

              <span>
                Start point
              </span>

              <input
                type="range"
                min="0"
                max="0"
                step="0.1"
                value="0"
                data-start-range="${actualIndex}"
              >

            </label>


            <label class="post-range-row">

              <span>
                Clip length
              </span>

              <input
                type="range"
                min="0.1"
                max="15"
                step="0.1"
                value="15"
                data-length-range="${actualIndex}"
              >

            </label>


            <button
              type="button"
              class="secondary-btn post-preview-clip-btn"
              data-preview-clip="${actualIndex}"
            >
              Preview selected clip
            </button>


          </div>

        </div>

      `;

    }
  );


  /*
   * PHOTO COLLECTION
   */

  if (photos.length) {

    html += `

      <div
        class="post-media-editor photo-collection-editor"
      >

        <div class="post-media-editor-head">

          <div>

            <strong>
              Photo post
            </strong>

            <span>
              ${photos.length}
              ${
                photos.length === 1
                  ? "photo"
                  : "photos"
              }
              · ${
                photos.length *
                PHOTO_SECONDS
              } seconds
            </span>

          </div>

        </div>


        <div class="post-photo-preview-grid">

          ${
            photos
              .map(
                (item, index) => {

                  const actualIndex =
                    postDraftMedia.indexOf(
                      item
                    );

                  return `

                    <div
                      class="post-photo-preview-item"
                    >

                      <img
                        src="${esc(item.url)}"
                        alt="Selected photo ${index + 1}"
                      >

                      <button
                        type="button"
                        class="post-photo-remove"
                        data-remove-media="${actualIndex}"
                      >
                        ×
                      </button>

                    </div>

                  `;

                }
              )
              .join("")
          }

        </div>


        <div class="post-photo-timing">

          Each photo plays for
          ${PHOTO_SECONDS} seconds.
          Total:
          <strong>
            ${photos.length * PHOTO_SECONDS}s
          </strong>

        </div>

      </div>

    `;

  }


  container.innerHTML =
    html;


  /*
   * Attach video metadata listeners.
   */

  videos.forEach(
    item => {

      const index =
        postDraftMedia.indexOf(
          item
        );


      const video =
        document.querySelector(
          `[data-preview-video="${index}"]`
        );


      if (!video) {
        return;
      }


      video.addEventListener(
        "loadedmetadata",
        () => {

          const duration =
            Number(
              video.duration
            );


          if (
            !Number.isFinite(
              duration
            ) ||
            duration <= 0
          ) {
            return;
          }


          item.duration =
            duration;


          item.start =
            Math.min(
              Number(item.start || 0),
              Math.max(
                0,
                duration - 0.1
              )
            );


          item.length =
            Math.min(
              Number(
                item.length ||
                Math.min(
                  MAX_VIDEO_SECONDS,
                  duration
                )
              ),
              MAX_VIDEO_SECONDS,
              duration
            );


          if (
            item.start +
              item.length >
            duration
          ) {

            item.start =
              Math.max(
                0,
                duration -
                  item.length
              );

          }


          const startRange =
            document.querySelector(
              `[data-start-range="${index}"]`
            );


          const lengthRange =
            document.querySelector(
              `[data-length-range="${index}"]`
            );


          if (startRange) {

            startRange.max =
              Math.max(
                0,
                duration -
                  item.length
              );

            startRange.value =
              item.start;

          }


          if (lengthRange) {

            lengthRange.max =
              Math.min(
                MAX_VIDEO_SECONDS,
                duration
              );

            lengthRange.value =
              item.length;

          }


          updatePostVideoEditor(
            index
          );

        },
        {
          once: true
        }
      );


      /*
       * If metadata is already ready.
       */

      if (
        video.readyState >= 1
      ) {

        video.dispatchEvent(
          new Event(
            "loadedmetadata"
          )
        );

      }

    }
  );


  /*
   * Start-range controls.
   */

  document
    .querySelectorAll(
      "[data-start-range]"
    )
    .forEach(
      range => {

        range.addEventListener(
          "input",
          () => {

            const index =
              Number(
                range.dataset.startRange
              );

            const item =
              postDraftMedia[index];


            if (!item) {
              return;
            }


            item.start =
              Number(
                range.value
              );


            const maxStart =
              Math.max(
                0,
                Number(item.duration || 0) -
                  Number(item.length || 0)
              );


            if (
              item.start >
              maxStart
            ) {

              item.start =
                maxStart;

              range.value =
                maxStart;

            }


            updatePostVideoEditor(
              index
            );

          }
        );

      }
    );


  /*
   * Clip-length controls.
   */

  document
    .querySelectorAll(
      "[data-length-range]"
    )
    .forEach(
      range => {

        range.addEventListener(
          "input",
          () => {

            const index =
              Number(
                range.dataset.lengthRange
              );

            const item =
              postDraftMedia[index];


            if (!item) {
              return;
            }


            item.length =
              Math.min(
                MAX_VIDEO_SECONDS,
                Number(
                  range.value
                )
              );


            const duration =
              Number(
                item.duration || 0
              );


            if (
              duration > 0
            ) {

              item.length =
                Math.min(
                  item.length,
                  duration
                );

              const maxStart =
                Math.max(
                  0,
                  duration -
                    item.length
                );


              if (
                item.start >
                maxStart
              ) {

                item.start =
                  maxStart;

              }


              const startRange =
                document.querySelector(
                  `[data-start-range="${index}"]`
                );


              if (startRange) {

                startRange.max =
                  maxStart;

                startRange.value =
                  item.start;

              }

            }


            updatePostVideoEditor(
              index
            );

          }
        );

      }
    );


  /*
   * Preview selected clip.
   */

  document
    .querySelectorAll(
      "[data-preview-clip]"
    )
    .forEach(
      button => {

        button.addEventListener(
          "click",
          () => {

            const index =
              Number(
                button.dataset.previewClip
              );

            previewPostClip(
              index
            );

          }
        );

      }
    );


  /*
   * Remove selected media.
   */

  document
    .querySelectorAll(
      "[data-remove-media]"
    )
    .forEach(
      button => {

        button.addEventListener(
          "click",
          event => {

            event.preventDefault();
            event.stopPropagation();


            const index =
              Number(
                button.dataset.removeMedia
              );


            removePostDraftMedia(
              index
            );

          }
        );

      }
    );

}


/* ---------------------------------------------------------
   UPDATE VIDEO EDITOR
   --------------------------------------------------------- */

function updatePostVideoEditor(
  index
) {

  const item =
    postDraftMedia[index];


  if (!item) {
    return;
  }


  const duration =
    Number(
      item.duration || 0
    );


  const start =
    Number(
      item.start || 0
    );


  const length =
    Math.min(
      MAX_VIDEO_SECONDS,
      Number(
        item.length ||
        Math.min(
          MAX_VIDEO_SECONDS,
          duration
        )
      )
    );


  const end =
    Math.min(
      duration,
      start + length
    );


  item.start =
    start;

  item.length =
    end - start;

  item.end =
    end;


  const startLabel =
    document.querySelector(
      `[data-start-label="${index}"]`
    );


  const endLabel =
    document.querySelector(
      `[data-end-label="${index}"]`
    );


  const lengthLabel =
    document.querySelector(
      `[data-length-label="${index}"]`
    );


  const durationLabel =
    document.querySelector(
      `[data-duration-label="${index}"]`
    );


  if (startLabel) {

    startLabel.textContent =
      formatPostSeconds(
        start
      );

  }


  if (endLabel) {

    endLabel.textContent =
      formatPostSeconds(
        end
      );

  }


  if (lengthLabel) {

    lengthLabel.textContent =
      formatPostSeconds(
        item.length
      );

  }


  if (durationLabel) {

    durationLabel.textContent =
      `Original: ${formatPostSeconds(
        duration
      )}`;

  }


  const video =
    document.querySelector(
      `[data-preview-video="${index}"]`
    );


  if (video) {

    video.dataset.trimStart =
      String(start);

    video.dataset.trimEnd =
      String(end);

  }

}


/* ---------------------------------------------------------
   PREVIEW SELECTED VIDEO CLIP
   --------------------------------------------------------- */

function previewPostClip(
  index
) {

  const item =
    postDraftMedia[index];


  const video =
    document.querySelector(
      `[data-preview-video="${index}"]`
    );


  if (
    !item ||
    !video ||
    !Number.isFinite(
      item.duration
    )
  ) {
    return;
  }


  const start =
    Number(
      item.start || 0
    );


  const end =
    Number(
      item.end ||
      Math.min(
        item.duration,
        start +
          Math.min(
            MAX_VIDEO_SECONDS,
            item.duration
          )
      )
    );


  video.currentTime =
    start;


  video.play().catch(
    () => {}
  );


  const stopPreview =
    () => {

      if (
        video.currentTime >=
        end
      ) {

        video.pause();

        video.currentTime =
          start;

        video.removeEventListener(
          "timeupdate",
          stopPreview
        );

      }

    };


  video.addEventListener(
    "timeupdate",
    stopPreview
  );

}


/* ---------------------------------------------------------
   REMOVE DRAFT MEDIA
   --------------------------------------------------------- */

function removePostDraftMedia(
  index
) {

  const item =
    postDraftMedia[index];


  if (!item) {
    return;
  }


  releasePostObjectUrl(
    item.url
  );


  postDraftMedia.splice(
    index,
    1
  );


  renderPostDraftPreview();

}


/* ---------------------------------------------------------
   HANDLE MEDIA SELECTION
   --------------------------------------------------------- */

function handlePostMediaSelection(
  fileList
) {

  const files =
    Array.from(
      fileList || []
    );


  if (!files.length) {
    return;
  }


  const images =
    files.filter(
      file =>
        file.type.startsWith(
          "image/"
        )
    );


  const videos =
    files.filter(
      file =>
        file.type.startsWith(
          "video/"
        )
    );


  // Accept every selected photo.
  // The publishing process will split them into groups of five.

  const acceptedImages = images;


  /*
   * Replace the previous draft.
   */

  resetPostDraft();


  /*
   * Photos.
   */

  acceptedImages.forEach(
    file => {

      postDraftMedia.push({

        kind:
          "image",

        file,

        url:
          createPostObjectUrl(
            file
          )

      });

    }
  );


  /*
   * Videos.
   */

  videos.forEach(
    file => {

      postDraftMedia.push({

        kind:
          "video",

        file,

        url:
          createPostObjectUrl(
            file
          ),

        duration:
          0,

        start:
          0,

        length:
          MAX_VIDEO_SECONDS,

        end:
          MAX_VIDEO_SECONDS

      });

    }
  );


  renderPostDraftPreview();


  const remaining =
    getRemainingDailyPosts();


  const resulting =
    getDraftPostCount();


  if (
    resulting >
    remaining
  ) {

    const note =
      document.querySelector(
        "#postDailyLimitNote"
      );


    if (note) {

      note.textContent =
        `This selection creates ${resulting} posts, but you have only ${remaining} post${remaining === 1 ? "" : "s"} remaining today.`;

      note.classList.add(
        "limit-warning"
      );

    }

  }

}


/* ---------------------------------------------------------
   DAILY LIMIT NOTE
   --------------------------------------------------------- */

function updatePostDailyLimitNote() {

  const note =
    document.querySelector(
      "#postDailyLimitNote"
    );


  if (!note) {
    return;
  }


  const used =
    getTodayPostCount();


  const remaining =
    getRemainingDailyPosts();


  const draftCount =
    getDraftPostCount();


  note.textContent =
    draftCount > 0
      ? `${used}/${MAX_DAILY_POSTS} used today · This selection creates ${draftCount} post${draftCount === 1 ? "" : "s"} · ${Math.max(0, remaining - draftCount)} remaining after posting.`
      : `${used}/${MAX_DAILY_POSTS} used today · ${remaining} post${remaining === 1 ? "" : "s"} remaining.`;


  note.classList.toggle(
    "limit-warning",
    draftCount >
      remaining
  );

}


/* ---------------------------------------------------------
   CREATE VIDEO POST
   --------------------------------------------------------- */

function openCreatePost() {

  const groups =
    state.groups.filter(
      group =>
        !isArchived(group.id)
    );


  if (!groups.length) {

    alert(
      "You need to belong to a group before creating a post."
    );

    return;
  }


  const remaining =
    getRemainingDailyPosts();


  if (
    remaining <= 0
  ) {

    alert(
      "You have reached your 10-post limit for today. Upgrade to Pro for the higher posting limit."
    );

    return;
  }


  resetPostDraft();


  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div
        class="modal post-creator-modal"
        data-stop-close
      >

        <div class="modal-head">

          <div>

            <div class="modal-title">
              Create Post
            </div>

            <div class="post-creator-subtitle">
              Video or photo post
            </div>

          </div>


          <button
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>

        </div>


        <form id="postForm">


          <!-- POST TARGET -->

          <div class="field post-target-field">

            <div class="post-target-heading">

              <label for="postTargetSearch">
                Post to
              </label>

              <button
                type="button"
                class="post-target-search-button"
                id="postTargetSearchToggle"
                aria-label="Search joined groups"
                aria-expanded="false"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="10.8" cy="10.8" r="6.8"></circle>
                  <path d="m16 16 5 5"></path>
                </svg>
              </button>

            </div>

            <input
              type="search"
              id="postTargetSearch"
              class="post-target-search"
              placeholder="Search your joined groups..."
              autocomplete="off"
              aria-label="Search joined groups"
              hidden
            >

            <div class="post-target-list">

              <label class="post-target-option all-groups-option">

                <input
                  type="checkbox"
                  id="postAllGroups"
                  checked
                >

                <span>All groups</span>

              </label>

              ${
                groups
                  .map(
                    group => `

                      <label class="post-target-option">

                        <input
                          type="checkbox"
                          class="post-group-checkbox"
                          value="${esc(group.id)}"
                        >

                        <span>${esc(group.name)}</span>

                      </label>

                    `
                  )
                  .join("")
              }

            </div>

          </div>


          <!-- MEDIA PICKER -->

          <div class="field">

            <label>
              Media
            </label>


            <label
              class="post-media-picker"
              for="postMedia"
            >

              <span
                class="post-media-picker-icon"
              >
                +
              </span>


              <span>

                <strong>
                  Select videos or photos
                </strong>

                <small>
                  Multiple videos or up to
                  ${MAX_PHOTOS_PER_POST}
                  photos
                </small>

              </span>

            </label>


            <input
              id="postMedia"
              type="file"
              accept="video/*,image/*"
              multiple
              hidden
            >

          </div>


          <!-- PREVIEW -->

          <div
            id="postMediaPreview"
            class="post-media-preview"
          >

            <div class="post-preview-empty">

              <div class="post-preview-empty-icon">
                +
              </div>

              <strong>
                Preview will appear here
              </strong>

              <span>
                Select videos or photos to begin.
              </span>

            </div>

          </div>


          <!-- DAILY LIMIT -->

          <div
          id="postDailyLimitNote"
          class="post-daily-limit-note"
          >
          ${getTodayPostCount()}/${MAX_DAILY_POSTS}
          used today ·
          ${getRemainingDailyPosts()}
          ${
             getRemainingDailyPosts() === 1
             ? "post"
             : "posts"
          }
          remaining.
          </div>


          <div class="form-note post-expiry-note">

            Posts disappear automatically
            after 2 days.

          </div>


          <div class="post-creator-actions">

            <button
              class="primary-btn"
              type="submit"
            >
              Create Post
            </button>


            <button
              class="secondary-btn"
              type="button"
              data-close
            >
              Cancel
            </button>

          </div>


        </form>

      </div>

    </div>

  `;


  /*
   * ALL GROUPS
   */

  const allGroups =
    $("#postAllGroups");


  const groupCheckboxes =
    [
      ...document.querySelectorAll(
        ".post-group-checkbox"
      )
    ];

  /*
   * POST TARGET GROUP SEARCH
   */

  const postTargetSearchToggle = $(
    "#postTargetSearchToggle"
  );

  const postTargetSearch = $(
    "#postTargetSearch"
  );

  const postTargetList = $(
    ".post-target-list"
  );

  if (
    postTargetSearchToggle &&
    postTargetSearch &&
    postTargetList
  ) {

    postTargetSearchToggle.addEventListener(
      "click",
      () => {

        const opening = postTargetSearch.hidden;

        postTargetSearch.hidden = !opening;

        postTargetSearchToggle.setAttribute(
          "aria-expanded",
          String(opening)
        );

        if (opening) {
          postTargetSearch.focus();
        } else {
          postTargetSearch.value = "";

          groupCheckboxes.forEach(checkbox => {
            checkbox.closest(
              ".post-target-option"
            ).hidden = false;
          });

          postTargetList.scrollTop = 0;
        }

      }
    );

    postTargetSearch.addEventListener(
      "input",
      () => {

        const searchTerm =
          postTargetSearch.value
            .trim()
            .toLowerCase();

        groupCheckboxes.forEach(checkbox => {

          const option = checkbox.closest(
            ".post-target-option"
          );

          const groupName =
            option.querySelector("span")
              ?.textContent
              .trim()
              .toLowerCase() || "";

          option.hidden =
            !groupName.includes(searchTerm);

        });

        postTargetList.scrollTop = 0;

      }
    );

  }

  if (allGroups) {

    allGroups.addEventListener(
      "change",
      () => {

        if (
          allGroups.checked
        ) {

          groupCheckboxes.forEach(
            checkbox => {

              checkbox.checked =
                false;

            }
          );

        }


        /*
         * If ALL is unchecked and
         * nothing else is selected,
         * restore ALL.
         */

        const selected =
          groupCheckboxes.some(
            checkbox =>
              checkbox.checked
          );


        if (
          !allGroups.checked &&
          !selected
        ) {

          allGroups.checked =
            true;

        }

      }
    );

  }


  /*
   * INDIVIDUAL GROUPS
   */

  groupCheckboxes.forEach(
    checkbox => {

      checkbox.addEventListener(
        "change",
        () => {

          if (
            checkbox.checked &&
            allGroups
          ) {

            allGroups.checked =
              false;

          }


          const selected =
            groupCheckboxes.some(
              item =>
                item.checked
            );


          if (
            !selected &&
            allGroups
          ) {

            allGroups.checked =
              true;

          }

        }
      );

    }
  );


  /*
   * MEDIA INPUT
   */

  const mediaInput =
    $("#postMedia");


  if (mediaInput) {

    mediaInput.addEventListener(
      "change",
      () => {

        handlePostMediaSelection(
          mediaInput.files
        );

        updatePostDailyLimitNote();

      }
    );

  }


  /*
   * FORM SUBMIT
   */

  const form =
    $("#postForm");


  if (form) {

    form.addEventListener(
      "submit",
      event => {

        event.preventDefault();

        createVideoPost();

      }
    );

  }

}


/* ---------------------------------------------------------
   CREATE VIDEO POST
   --------------------------------------------------------- */

async function createVideoPost() {

  if (
    !state.currentUser?.locationName ||
    !state.currentUser?.timezone
  ) {
    alert(
      "Please set your location in Settings before posting."
    );

    state.screen = "settings";
    saveState();
    render();

    return;
  }

  if (!postDraftMedia.length) {
    alert("Select at least one video or photo.");
    return;
  }

  const remaining = getRemainingDailyPosts();
  const resultingPosts = getDraftPostCount();

  if (resultingPosts > remaining) {
    alert(
      `This selection creates ${resultingPosts} posts, but you only have ${remaining} post${remaining === 1 ? "" : "s"} remaining today.`
    );
    return;
  }

  /* RESOLVE TARGET GROUPS */

  const allGroupsCheckbox = $("#postAllGroups");

  const selectedGroupIds = [
    ...document.querySelectorAll(
      ".post-group-checkbox:checked"
    )
  ]
    .map(checkbox => checkbox.value)
    .filter(Boolean);

  let groupIds = [];

  if (allGroupsCheckbox?.checked) {
    groupIds = state.groups
      .filter(group => !isArchived(group.id))
      .map(group => group.id);
  } else {
    groupIds = selectedGroupIds;
  }

  if (!groupIds.length) {
    alert("Select at least one group.");
    return;
  }

  groupIds = groupIds.filter(id => getGroup(id));

  if (!groupIds.length) {
    alert("The selected groups are no longer available.");
    return;
  }

  /* VALIDATE VIDEOS */

  const invalidVideo = postDraftMedia.find(item => {

    if (item.kind !== "video") return false;

    const length = Number(item.length || 0);

    return (
      !Number.isFinite(length) ||
      length <= 0 ||
      length > MAX_VIDEO_SECONDS
    );

  });

  if (invalidVideo) {
    alert("Every video post must be 15 seconds or less.");
    return;
  }

  /* BUILD QUEUE RECORDS */

  const createdAt = now();
  const queuedPosts = [];

  const videoItems = postDraftMedia.filter(
    item => item.kind === "video"
  );

  for (const item of videoItems) {

    queuedPosts.push({

      id: uid("pending-post"),

      type: "video",

      groupIds: [...groupIds],

      files: [{
        file: item.file,
        start: Number(item.start || 0),
        duration: Number(item.duration || 0),
        length: Number(item.length || 0),
        end: Number(item.end || 0)
      }],

      status: "queued",

      error: "",

      createdAt,

      previewUrl: ""

    });

  }

  /* PHOTOS: ONE POST PER BATCH OF FIVE */

  const photos = postDraftMedia.filter(
    item => item.kind === "image"
  );

  for (
    let photoStart = 0;
    photoStart < photos.length;
    photoStart += MAX_PHOTOS_PER_POST
  ) {

    const photoBatch = photos.slice(
      photoStart,
      photoStart + MAX_PHOTOS_PER_POST
    );

    queuedPosts.push({

      id: uid("pending-post"),

      type: "photos",

      groupIds: [...groupIds],

      files: photoBatch.map(item => ({
        file: item.file
      })),

      status: "queued",

      error: "",

      createdAt,

      previewUrl: ""

    });

  }

  /* SAVE EVERYTHING BEFORE CLOSING THE COMPOSER */

  const savedQueueIds = [];

  try {

    for (const post of queuedPosts) {

      await simpoSaveQueuedPost(post);

      savedQueueIds.push(post.id);

    }

  } catch (error) {

    console.error(
      "Could not save posts to the background queue:",
      error
    );

    for (const id of savedQueueIds) {

      try {
        await simpoDeleteQueuedPost(id);
      } catch (cleanupError) {
        console.error(cleanupError);
      }

    }

    alert(
      "Your media could not be saved for background uploading. Please try again."
    );

    return;
  }

  /* CREATE PREVIEWS AND ADD TO THE LIVE QUEUE */

  for (const post of queuedPosts) {

    const firstFile = post.files?.[0]?.file;

    if (firstFile) {
      post.previewUrl = createPostObjectUrl(firstFile);
    }

    pendingPostUploads.push(post);

  }

  /* RELEASE THE ORIGINAL DRAFT PREVIEWS */

  postDraftMedia.forEach(item => {
    releasePostObjectUrl(item.url);
  });

  postDraftMedia = [];

  /* CLOSE COMPOSER IMMEDIATELY */

  modalRoot.innerHTML = "";

  state.postFilter = "all";
  state.screen = "posts";

  saveState();
  render();

  setTimeout(() => {
    updatePostDailyLimitNote();
  }, 0);

  /* START UPLOADING WITHOUT HOLDING THE SCREEN OPEN */

  void (async () => {

    for (const post of queuedPosts) {

      await simpoProcessPendingPost(post.id);

    }

  })();

}


/* =========================================
   ADMIN — PRIVATE ADMIN SEARCH
========================================= */

async function renderAdminSearch() {

  setHeader(
    "SIMPOCHAT ADMIN",
    "Search administration"
  );

  screen.innerHTML = `
    <div class="settings-page admin-search-page">

      <section class="settings-section">

        <div class="section-title">
          Admin Search
        </div>

        <div class="section-note">
          Search users, groups and reports.
        </div>

        <input
          id="adminSearchInput"
          class="form-input"
          type="search"
          placeholder="Search administration..."
          autocomplete="off"
          value="${esc(state.adminSearchQuery || "")}"
        >

        <div id="adminSearchResults">
          Loading admin records...
        </div>

      </section>

    </div>
  `;

  const input = $("#adminSearchInput");
  const results = $("#adminSearchResults");

  if (!input || !results) return;

  let records = [];

  function showResults() {

    const query = String(
      input.value || ""
    ).trim().toLowerCase();

    state.adminSearchQuery = input.value;

    if (!query) {
      results.innerHTML =
        `<p class="section-note">
          Enter a name, email, group or report keyword.
        </p>`;
      return;
    }

    const matches = records.filter(item =>
      item.searchText.includes(query)
    );

    results.innerHTML = matches.length
      ? matches.slice(0, 40).map(item => `
          <button
            class="admin-search-result"
            data-action="admin-section"
            data-section="${item.section}"
          >
            <strong>${esc(item.title)}</strong>
            <small>
              ${esc(item.type)} · ${esc(item.detail)}
            </small>
          </button>
        `).join("")
      : `<p class="section-note">
          No matching admin records found.
        </p>`;
  }

  input.addEventListener("input", showResults);

  try {

    const access = await callSimpoAdmin(
      "admin_status"
    );

    if (!access.is_admin || !access.role) {
      throw new Error("Administrator access is not active.");
    }

    const responses = await Promise.allSettled([
      callSimpoAdmin("admin_list_users"),
      callSimpoAdmin("admin_list_groups"),
      callSimpoAdmin("admin_list_reports")
    ]);

    if (state.screen !== "admin-search") return;

    const users =
      responses[0].status === "fulfilled"
        ? safeArray(responses[0].value.users)
        : [];

    const groups =
      responses[1].status === "fulfilled"
        ? safeArray(responses[1].value.groups)
        : [];

    const reports =
      responses[2].status === "fulfilled"
        ? safeArray(responses[2].value.reports)
        : [];

    records = [
      ...users.map(user => ({
        section: "users",
        type: "User",
        title: user.name || "Unnamed user",
        detail: user.email || user.access_status || "",
        searchText: JSON.stringify(user).toLowerCase()
      })),

      ...groups.map(group => ({
        section: "groups",
        type: "Group",
        title: group.name || "Unnamed group",
        detail: group.category || "",
        searchText: JSON.stringify(group).toLowerCase()
      })),

      ...reports.map(report => ({
        section: "reports",
        type: "Report",
        title:
          report.title ||
          report.reason ||
          `Report ${report.id || ""}`,
        detail: report.status || "Submitted",
        searchText: JSON.stringify(report).toLowerCase()
      }))
    ];

    showResults();

  } catch (error) {

    results.textContent =
      error.message || "Admin search failed.";

  }
}


/* ---------------------------------------------------------
   SEARCH
   --------------------------------------------------------- */

function renderSearch() {

  setHeader(
    "Search",
    "Find groups"
  );


  screen.innerHTML = `

    <div class="search-page">


      <div class="search-box">

        <span>
          ⌕
        </span>

        <input
          id="groupSearchInput"
          type="search"
          autocomplete="off"
          placeholder="Search groups"
          value="${esc(
            state.searchQuery || ""
          )}"
        >

      </div>


      <div id="searchResults">
      </div>


    </div>

  `;


  const input =
    $("#groupSearchInput");


  if (input) {

    input.addEventListener(
      "input",
      () => {

        state.searchQuery =
          input.value;

        renderSearchResults();

      }
    );

  }


  renderSearchResults();
}


/* ---------------------------------------------------------
   SEARCH RESULTS
   --------------------------------------------------------- */

// Prevent outdated search requests from replacing newer results.
let searchRequestVersion = 0;

async function renderSearchResults() {

  const requestVersion =
    ++searchRequestVersion;

  const container =
    $("#searchResults");


  if (!container) {
    return;
  }


  const query =
    String(
      state.searchQuery || ""
    )
      .trim()
      .toLowerCase();


  /*
   * No query:
   * show all discoverable groups.
   */

  let groups = [];

  try {

    const sessionToken =
      localStorage.getItem(
        SESSION_TOKEN_KEY
      );

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            ...(sessionToken
              ? {
                  "Authorization":
                    `Bearer ${sessionToken}`
                }
              : {})
          },

          body: JSON.stringify({
            action:
              "search_groups",

            query
          })
        }
      );

    const data =
      await response.json();
     
    // Ignore results from an older search or closed screen.
    if (
      requestVersion !== searchRequestVersion ||
      state.screen !== "search" ||
      String(state.searchQuery || "").trim().toLowerCase() !== query
    ) {
      return;
    }
     
    if (
      response.ok &&
      data.allowed === true
    ) {

      groups =
        safeArray(
          data.groups
        ).map(
          remoteGroup => ({
            id:
              remoteGroup.id,

            name:
              remoteGroup.name,

            icon:
               remoteGroup.icon ||
               remoteGroup.name
               ?.charAt(0)
               ?.toUpperCase() ||
               "G",
             
             photo:
                remoteGroup.photo_url ||
                "",
             
             hue:
                randomHue(),

            category:
              safeArray(
                remoteGroup.category
              ),

            members:
               [],
             
             memberCount:
                Number(remoteGroup.member_count || 0),

            join_mode:
              remoteGroup.join_mode,

            approval_mode:
              remoteGroup.approval_mode,

            creatorId:
              remoteGroup.creator_id,

            isOfficial:
              remoteGroup.is_official === true,

            isVerifiedBusiness:
               remoteGroup.is_verified_business === true,

            joinStatus:
               remoteGroup.join_status || "available",

             remote:
                true
          })
        );

    }

  } catch (error) {

    console.error(
      "Remote group search failed:",
      error
    );

    groups = [];

  }

   
  // Never allow an outdated request to update the results.
  if (
    requestVersion !== searchRequestVersion ||
    state.screen !== "search" ||
    String(state.searchQuery || "").trim().toLowerCase() !== query
  ) {
    return;
  }

   
  const renderGroupList = list => `
    <div class="group-list">
      ${list.map(group => renderSearchGroup(group)).join("")}
    </div>
  `;

  if (query) {
    // Search results are already ranked by Supabase:
    // Official, Verified Business, then Ordinary.
    container.innerHTML = groups.length
      ? renderGroupList(groups)
      : `
        <div class="empty">
          <div class="empty-icon">⌕</div>
          <h3>No groups found</h3>
          <p>Try another group name or category.</p>
        </div>
      `;
  } else {
    // Directory:
    // 1. Joined Verified Business Groups
    // 2. Joined Official Groups
    // 3. More Verified Business Groups
    // 4. More Official Groups
    //
    // Ordinary groups stay on the Home screen.

    const joinedBusiness = groups.filter(
      group =>
        group.isVerifiedBusiness &&
        group.joinStatus === "member"
    );

    const joinedOfficial = groups.filter(
      group =>
        group.isOfficial &&
        group.joinStatus === "member"
    );

    const moreBusiness = groups.filter(
      group =>
        group.isVerifiedBusiness &&
        group.joinStatus !== "member"
    );

    const moreOfficial = groups.filter(
      group =>
        group.isOfficial &&
        group.joinStatus !== "member"
    );

    const section = (heading, list) => list.length
      ? `
        <section class="directory-section">
          <div class="directory-section-title">
            ${heading}
          </div>
          ${renderGroupList(list)}
        </section>
      `
      : "";

    container.innerHTML =
      section("VERIFIED BUSINESS GROUPS", joinedBusiness) +
      section("OFFICIAL GROUPS", joinedOfficial) +
      section("MORE VERIFIED BUSINESS GROUPS TO EXPLORE", moreBusiness) +
      section("MORE OFFICIAL GROUPS TO EXPLORE", moreOfficial) ||
      `
        <div class="empty">
          <div class="empty-icon">⌕</div>
          <h3>No groups to explore yet</h3>
          <p>Verified Business and Official Groups will appear here.</p>
        </div>
      `;
  }


  container
    .querySelectorAll(
      "[data-request-group]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          requestToJoinGroup(
             button.dataset.requestGroup,
             button
          );

        }
      );

    });

     container
    .querySelectorAll(
      "[data-open-group]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          openGroup(
            button.dataset.openGroup
          );

        }
      );

    });
}


/* ---------------------------------------------------------
   SEARCH GROUP CARD
   --------------------------------------------------------- */

function renderSearchGroup(
  group
) {

  const alreadyMember =
    state.groups.some(
      item =>
        item.id === group.id
    );


  const requested =
    Boolean(
      state.joinRequests[
        group.id
      ]
    );


  return `

    <div class="group-card search-group-card">

      <span
        class="group-avatar ${group.photo ? "has-photo" : ""}"
        style="--h:${group.hue}"
      >
        ${
          group.photo
            ? `
              <img
                src="${esc(group.photo)}"
                alt="${esc(group.name)}"
              >
            `
            : esc(group.icon)
        }
      </span>

      <span class="group-copy">

        <span class="group-name">
          ${esc(group.name)}
        </span>
        
        <span class="group-meta">
        
        ${safeArray(
           group.category
        )
          .map(esc)
          .join(" · ")}
          
          · ${Number(group.memberCount || 0)} members
          
          ${
             group.isOfficial
             ? `
             <span style="
             display:inline-block;
             margin-left:6px;
             padding:2px 7px;
             border-radius:10px;
             background:rgba(145,90,255,.15);
             color:#a879ff;
             font-size:10px;
             font-weight:700;
             ">
             OFFICIAL
             </span>
             `
             : ""
          }
          
          </span>

      </span>


      ${
        alreadyMember
          ? `
            <button
              class="small-action-btn"
              data-open-group="${esc(
                group.id
              )}"
            >
              Open
            </button>
          `
          : requested
            ? `
              <span class="status-label">
                Requested
              </span>
            `
            : `
              <button
                class="small-action-btn"
                data-request-group="${esc(
                  group.id
                )}"
              >
                Join
              </button>
            `
      }

    </div>

  `;
}


/* ---------------------------------------------------------
   JOIN REQUEST
   --------------------------------------------------------- */

async function requestToJoinGroup(
  groupId,
  button = null
) {

  if (!groupId) {
    return;
  }

  const originalButtonText =
    button?.textContent || "Join";

  if (button) {
    button.disabled = true;
    button.textContent = "Joining...";
    button.style.opacity = "0.7";
  }

  function restoreJoinButton() {
    if (!button) return;

    button.disabled = false;
    button.textContent = originalButtonText;
    button.style.opacity = "";
  }

  if (!groupId) {
    return;
  }


  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {

  restoreJoinButton();

  alert(
    "Your SimpoChat session has expired. Please continue again."
  );

  return;
}


  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action:
              "join_group",

            group_id:
              groupId
          })
        }
      );


    const data =
      await response.json();


     if (
        !response.ok ||
        data.allowed !== true
     ) {

        restoreJoinButton();

        alert(
           data.message ||
           "Unable to join this group."
        );

        return;

     }


    const remoteGroup =
      data.group;


    /*
     * Store the real Supabase group locally
     * so Open/Profile/Chat can use it.
     */

    if (remoteGroup) {

      const existingIndex =
        state.groups.findIndex(
          group =>
            group.id ===
            remoteGroup.id
        );


      const localGroup = {

        id:
          remoteGroup.id,

        name:
          remoteGroup.name,

        icon:
          remoteGroup.icon ||
          remoteGroup.name
            ?.charAt(0)
            ?.toUpperCase() ||
          "G",

        photo:
          remoteGroup.photo_url ||
          remoteGroup.photo ||
          "",

        hue:
          randomHue(),

        category:
          safeArray(
            remoteGroup.category
          ),

        members:
          safeArray(
            remoteGroup.members
          ),

        join_mode:
          remoteGroup.join_mode ||
          remoteGroup.join_policy,

        approval_mode:
          remoteGroup.approval_mode ||
          remoteGroup.join_approval,

        creatorId:
          remoteGroup.created_by ||
          remoteGroup.creator_id,

        admin:
          remoteGroup.join_status ===
          "member" &&
          (
            remoteGroup.created_by ===
            state.currentUser?.id
          )

      };


      if (
        existingIndex >= 0
      ) {

        state.groups[
          existingIndex
        ] = {
          ...state.groups[
            existingIndex
          ],
          ...localGroup
        };

      } else if (
        data.join_status ===
        "member"
      ) {

        state.groups.push(
          localGroup
        );

      }

    }


/*
 * Open groups:
 * the user is now a real member.
 *
 * Open immediately using the group already
 * returned by the join request.
 * Fetch full group details in the background.
 */

if (
  data.join_status ===
  "member"
) {

  delete state.joinRequests[
    groupId
  ];

  state.selectedGroup =
    groupId;

  state.screen =
    "group-chat";

  saveState();

  render();

  /*
   * Refresh full group details without
   * blocking the opening of the chat.
   */

  fetch(
    SIMPOCHAT_ACCESS_URL,
    {
      method: "POST",

      headers: {
        "Content-Type":
          "application/json",

        "Authorization":
          `Bearer ${sessionToken}`
      },

      body: JSON.stringify({
        action: "get_group",
        group_id: groupId
      })
    }
  )
  .then(response =>
    response.json()
  )
  .then(groupData => {

    if (
      !groupData.allowed ||
      !groupData.group
    ) {
      return;
    }

    const fullGroup =
      groupData.group;

    const existingIndex =
      state.groups.findIndex(
        group =>
          group.id === groupId
      );

    const fullLocalGroup = {

      id:
        fullGroup.id,

      name:
        fullGroup.name,

      icon:
        fullGroup.icon ||
        fullGroup.name
          ?.charAt(0)
          ?.toUpperCase() ||
        "G",

      photo:
        fullGroup.photo_url ||
        "",

      hue:
        randomHue(),

      category:
        safeArray(
          fullGroup.category
        ),

      members:
        safeArray(
          fullGroup.members
        ),

      join_mode:
        fullGroup.join_mode,

      approval_mode:
        fullGroup.approval_mode,

      creatorId:
        fullGroup.created_by,

      admin:
        safeArray(
          fullGroup.members
        ).some(
          member =>
            member.id ===
              state.currentUser?.id &&
            (
              member.role ===
                "admin" ||
              member.role ===
                "creator"
            )
        )

    };

    if (existingIndex >= 0) {

      state.groups[
        existingIndex
      ] = {
        ...state.groups[
          existingIndex
        ],
        ...fullLocalGroup
      };

    } else {

      state.groups.push(
        fullLocalGroup
      );

    }

    saveState();

    /*
     * Refresh the screen only if the
     * user is still in this group.
     */

    if (
      state.screen ===
        "group-chat" &&
      state.selectedGroup ===
        groupId
    ) {
      render();
    }

  })
  .catch(error => {

    console.warn(
      "Background group refresh failed:",
      error
    );

  });

  return;
}


    /*
     * Approval groups:
     * keep the request as pending.
     */

    if (
      data.join_status ===
      "pending"
    ) {

      state.joinRequests[
        groupId
      ] = {

        createdAt:
          now(),

        status:
          "pending"

      };

      saveState();

      renderSearchResults();

      alert(
        `Join request sent to ${
          remoteGroup?.name ||
          "this group"
        }.`
      );

      return;

    }


  } catch (error) {

    console.error(
      "Join group failed:",
      error
    );
     
    restoreJoinButton();
     
    alert(
      "Unable to connect to SimpoChat right now."
    );

  }

}


/* =========================================================
   SIMPOCHAT ADMIN DASHBOARD
   REPORT MANAGEMENT
   ========================================================= */

function chooseGroupProfilePhoto() {
  return new Promise((resolve, reject) => {
    const wrapper = document.createElement("div");
    wrapper.style.cssText = [
      "position:fixed",
      "left:16px",
      "right:16px",
      "bottom:20px",
      "z-index:999999",
      "display:flex",
      "flex-direction:column",
      "gap:10px",
      "padding:16px",
      "border-radius:16px",
      "background:#211b2d",
      "color:#fff",
      "box-shadow:0 8px 32px rgba(0,0,0,.4)",
      "font:14px sans-serif"
    ].join(";");

    const message = document.createElement("div");
    message.textContent =
      "Choose a group profile photo from your phone.";
    message.style.cssText = "text-align:center;line-height:1.4;";

    const chooseLabel = document.createElement("label");
    chooseLabel.textContent = "Choose Photo";
    chooseLabel.style.cssText = [
      "display:block",
      "padding:14px",
      "border-radius:10px",
      "background:#8b5cf6",
      "color:#fff",
      "font-weight:700",
      "text-align:center",
      "cursor:pointer"
    ].join(";");

    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp,image/gif";
    input.setAttribute("aria-label", "Choose group profile photo");
    input.style.cssText =
      "position:absolute;width:1px;height:1px;opacity:0;overflow:hidden;";

    chooseLabel.appendChild(input);

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = "Cancel";
    cancelButton.style.cssText =
      "padding:11px;border:1px solid rgba(255,255,255,.35);border-radius:10px;background:transparent;color:#fff;font:inherit;";

    const finish = (value) => {
      wrapper.remove();
      resolve(value);
    };

    cancelButton.addEventListener(
      "click", () => finish(""), { once: true }
    );

    input.addEventListener(
      "cancel", () => finish(""), { once: true }
    );

    input.addEventListener("change", () => {
      const file = input.files?.[0];

      if (!file) {
        finish("");
        return;
      }

      const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif"
      ];

      if (!allowedTypes.includes(file.type)) {
        wrapper.remove();
        reject(new Error("Choose a JPG, PNG, WEBP or GIF image."));
        return;
      }

      if (file.size <= 0 || file.size > 6 * 1024 * 1024) {
        wrapper.remove();
        reject(new Error("Choose a group photo smaller than 6 MB."));
        return;
      }

      const reader = new FileReader();

      reader.onload = () => {
        if (typeof reader.result !== "string") {
          wrapper.remove();
          reject(new Error("The selected group photo could not be read."));
          return;
        }

        finish(reader.result);
      };

      reader.onerror = () => {
        wrapper.remove();
        reject(new Error("The selected group photo could not be read."));
      };

      reader.readAsDataURL(file);
    }, { once: true });

    wrapper.appendChild(message);
    wrapper.appendChild(chooseLabel);
    wrapper.appendChild(cancelButton);
    document.body.appendChild(wrapper);
  });
}


async function callSimpoAdmin(action, payload = {}) {

  const { data, error } =
    await simpoAdminAuth.auth.getSession();

  if (error) throw error;

  const token = data.session?.access_token;

  if (!token) {
    throw new Error(
      "Administrator session expired. Sign in again."
    );
  }

  const response = await fetch(
    SIMPOCHAT_ACCESS_URL,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY,
        "Authorization": `Bearer ${token}`
      },

      body: JSON.stringify({
        action,
        ...payload
      })
    }
  );

  const result = await response.json();

  if (!response.ok || !result.allowed) {
    throw new Error(
      result.message || "Administrator request failed."
    );
  }

  return result;
}


/* =========================================
   ADMIN — INDIVIDUAL SECTION SCREENS
========================================= */

async function renderAdminAdministratorWorkspace(
  userId,
  container
) {

  if (!userId || !container) return;

  container.innerHTML = `
    <div class="admin-loading">
      Loading administrator workspace...
    </div>
  `;

  try {

    const result = await callSimpoAdmin(
      "admin_get_administrator_workspace",
      {
        user_id: userId
      }
    );

    const workspace = result.workspace || {};
    const profile = workspace.profile || {};

    const access = await callSimpoAdmin(
      "admin_status"
    );

    const occupation = Array.isArray(profile.occupation)
      ? profile.occupation.join(", ")
      : profile.occupation || "Not provided";

    container.innerHTML = `

      <div class="admin-management-head">

        <div class="admin-management-title">

          <div class="section-title">
            Administrator Workspace
          </div>

          <div class="section-note">
            Administrator account information.
          </div>

        </div>

      </div>

      ${
        workspace.read_only
          ? `
            <div class="admin-empty">
              You are inspecting this administrator's workspace.
              This workspace is read-only.
            </div>
          `
          : ""
      }

      <div class="admin-management-results">

        <article class="admin-user-card">

          <div class="admin-user-avatar">
            🛡️
          </div>

          <div class="admin-user-info">

            <strong>
              ${esc(profile.name || "Administrator")}
            </strong>

            <p>
              ${esc(profile.email || "Email unavailable")}
            </p>

            <small>
              Role:
              ${esc(
                String(workspace.role || "admin")
                  .replaceAll("_", " ")
              )}
            </small>

            <span class="admin-user-status ${
              workspace.status === "active"
                ? "allowed"
                : "blocked"
            }">
              ${esc(workspace.status || "unknown")}
            </span>

          </div>

        </article>

        <div class="settings-section">

          <div class="section-title">
            Profile Information
          </div>

          <p>
            <strong>Name:</strong>
            ${esc(profile.name || "Not provided")}
          </p>

          <p>
            <strong>Email:</strong>
            ${esc(profile.email || "Not provided")}
          </p>

          <p>
            <strong>Occupation:</strong>
            ${esc(occupation)}
          </p>

          <p>
            <strong>Administrator since:</strong>
            ${workspace.created_at
              ? esc(new Date(workspace.created_at).toLocaleDateString())
              : "Unavailable"}
          </p>

        </div>

        ${
          !workspace.read_only
            ? `
              <div class="settings-section">

                <div class="section-title">
                  Group Creation
                </div>

                <div class="section-note">
                  Create and establish groups on SimpoChat.
                </div>

                ${
                  access.can_create_official_groups
                    ? `
                      <button
                        type="button"
                        class="settings-button"
                        data-action="admin-create-official-group"
                      >
                        + Create Official Group
                      </button>
                    `
                    : ""
                }

                ${
                  access.can_create_verified_business_accounts
                    ? `
                      <button
                        type="button"
                        class="settings-button"
                        data-action="admin-create-verified-business-group"
                      >
                        + Create Verified Business Group
                      </button>
                    `
                    : ""
                }

                ${
                  !access.can_create_official_groups &&
                  !access.can_create_verified_business_accounts
                    ? `
                      <p class="section-note">
                        You do not have group creation permissions.
                      </p>
                    `
                    : ""
                }

              </div>
            `
            : ""
        }


        <div class="settings-section">

          <div class="section-title">
            Group Management
          </div>

          <div class="section-note">
            View and search all present SimpoChat groups.
          </div>

          <button
            type="button"
            class="settings-button"
            data-action="admin-section"
            data-section="groups"
          >
            View All Groups
          </button>

        </div>

        ${
          access.can_create_official_groups ||
          access.can_create_verified_business_accounts ||
          access.can_delete_groups
            ? `
              <div class="settings-section">

                <div class="section-title">
                  Group Actions
                </div>

                <div class="section-note">
                  Search for a group and perform an authorized action.
                </div>

                ${
                  access.can_create_official_groups
                    ? `
                      <button
                        type="button"
                        class="settings-button"
                        data-action="admin-open-group-action"
                        data-group-action="official"
                      >
                        Verify Official Groups
                      </button>
                    `
                    : ""
                }

                ${
                  access.can_create_verified_business_accounts
                    ? `
                      <button
                        type="button"
                        class="settings-button"
                        data-action="admin-open-group-action"
                        data-group-action="business"
                      >
                        Verify Business Groups
                      </button>
                    `
                    : ""
                }

                ${
                  access.can_delete_groups
                    ? `
                      <button
                        type="button"
                        class="settings-button admin-delete-group-button"
                        data-action="admin-open-group-action"
                        data-group-action="delete"
                      >
                        Delete Groups
                      </button>
                    `
                    : ""
                }

              </div>
            `
            : ""
        }

      </div>

      <button
        type="button"
        class="settings-button"
        id="adminWorkspaceBack"
      >
        Back to Administrators
      </button>

    `;

    container.querySelector(
      "#adminWorkspaceBack"
    )?.addEventListener("click", () => {

      renderAdminSection("administrators");

    });

  } catch (error) {

    container.innerHTML = `
      <div class="admin-error">
        ${esc(
          error.message ||
          "Unable to load this administrator workspace."
        )}
      </div>

      <button
        type="button"
        class="settings-button"
        id="adminWorkspaceBack"
      >
        Back to Administrators
      </button>
    `;

    container.querySelector(
      "#adminWorkspaceBack"
    )?.addEventListener("click", () => {

      renderAdminSection("administrators");

    });

  }

}

async function renderAdminSection(section) {

  const sections = {
    users: {
      title: "Users",
      description: "Profiles, access and user management"
    },
    groups: {
      title: "Groups",
      description: "Manage all SimpoChat groups"
    },
    administrators: {
      title: "Administrators",
      description: "Admin accounts and permissions"
    },
    activity: {
      title: "Activity Logs",
      description: "Record administrative actions"
    },
    settings: {
      title: "Settings",
      description: "Platform administration settings"
    }
  };

  const config = sections[section];

  if (!config) {
    state.screen = "admin-dashboard";
    render();
    return;
  }

  setHeader(
    "SIMPOCHAT ADMIN",
    config.title
  );

  screen.innerHTML = `
    <div class="settings-page admin-section-page ${
      section === "users" || section === "groups"
        ? "admin-management-page"
        : ""
    }">

      <section class="settings-section">

        <div class="section-title">
          ${config.title}
        </div>

        <div class="section-note">
          ${config.description}
        </div>

        <div id="admin-section-content">
          Loading...
        </div>

      </section>

      <button
        class="settings-button"
        data-action="admin-dashboard"
      >
        Back to Dashboard
      </button>

    </div>
  `;

  try {

    const access = await callSimpoAdmin(
      "admin_status"
    );

    if (!access.is_admin || !access.role) {
      throw new Error(
        "Administrator access is not active."
      );
    }
     
     if (
        section === "settings" &&
        access.role !== "super_admin"
     ) {
        throw new Error(
           "Only the Super Admin can access administrator settings."
        );
     }

    window.SIMPOCHAT_ADMIN = {
      role: access.role,
      user: access.user
    };
     
    const container =
      document.getElementById(
        "admin-section-content"
      );

    if (!container) return;

    if (section === "users") {

      const result = await callSimpoAdmin(
        "admin_list_users"
      );

      const users = safeArray(result.users);

      const allowedCount = users.filter(
        user => user.access_status === "allowed"
      ).length;

      const blockedCount = users.filter(
        user => user.access_status === "blocked"
      ).length;

      container.innerHTML = `
      <div class="admin-management-head">
      
      <div class="admin-management-title">
      <div class="section-title">Users</div>
      <div class="section-note">
      Profiles, access and user management
      </div>
      </div>
      
      <div class="admin-user-stats">
      
      <div class="admin-user-stat">
      <strong>${users.length}</strong>
      <small>Total users</small>
      </div>
      
      <div class="admin-user-stat">
      <strong>${allowedCount}</strong>
      <small>Allowed</small>
      </div>
      
      <div class="admin-user-stat">
      <strong>${blockedCount}</strong>
      <small>Blocked</small>
      </div>
      
      </div>
      
      <div class="admin-user-toolbar">
      
      <input
      id="adminUserSearch"
      type="search"
      placeholder="Search name or email..."
      autocomplete="off"
      >
      
      <select id="adminUserFilter">
      <option value="all">All users</option>
      <option value="allowed">Allowed</option>
      <option value="blocked">Blocked</option>
      </select>
      
      </div>
      
      </div>
      
      <div class="admin-management-results" id="adminUserList"></div>
      `;

      const searchInput =
        document.getElementById("adminUserSearch");

      const filterInput =
        document.getElementById("adminUserFilter");

      const userList =
        document.getElementById("adminUserList");

      function displayUsers() {

        const query = String(
          searchInput.value || ""
        ).trim().toLowerCase();

        const filter = filterInput.value;

        const filtered = users.filter(user => {

          const matchesSearch =
            String(user.name || "").toLowerCase().includes(query) ||
            String(user.email || "").toLowerCase().includes(query);

          const matchesStatus =
            filter === "all" ||
            user.access_status === filter;

          return matchesSearch && matchesStatus;
        });

        userList.innerHTML = filtered.length
          ? filtered.map(user => {

              const status =
                user.access_status === "blocked"
                  ? "Blocked"
                  : "Allowed";

              const date = user.created_at
                ? new Date(user.created_at).toLocaleDateString()
                : "Unknown";

              return `
                <div class="admin-user-card">

                  <div class="admin-user-avatar">
                    👤
                  </div>

                  <div class="admin-user-info">

                    <strong>
                      ${esc(user.name || "Unnamed user")}
                    </strong>

                    <p>
                      ${esc(user.email || "")}
                    </p>

                    <small>
                      Joined: ${esc(date)}
                    </small>

                    <span class="admin-user-status ${status.toLowerCase()}">
                      ${status}
                    </span>

                  </div>

                </div>
              `;

            }).join("")
          : `
            <div class="section-note">
              No matching users found.
            </div>
          `;
      }

      searchInput.addEventListener(
        "input",
        displayUsers
      );

      filterInput.addEventListener(
        "change",
        displayUsers
      );

      displayUsers();

      return;
    }


    if (section === "groups") {

      const result = await callSimpoAdmin(
        "admin_list_groups"
      );

      const groups = safeArray(result.groups);

      const officialCount = groups.filter(
        group => group.is_official === true
      ).length;

      const businessCount = groups.filter(
        group => group.is_verified_business === true
      ).length;

      const communityCount = groups.filter(
        group =>
          group.is_official !== true &&
          group.is_verified_business !== true
      ).length;

      container.innerHTML = `
      
      <div class="admin-management-head">
      
      <div class="admin-management-title">
      <div class="section-title">Groups</div>
      <div class="section-note">
      Manage all SimpoChat groups
      </div>
      </div>
      
      <div class="admin-user-stats">
      
      <div class="admin-user-stat">
      <strong>${groups.length}</strong>
      <small>Total groups</small>
      </div>
      
      <div class="admin-user-stat">
      <strong>${officialCount}</strong>
      <small>Official</small>
      </div>

      <div class="admin-user-stat">
      <strong>${businessCount}</strong>
      <small>Verified Business</small>
      </div>

      <div class="admin-user-stat">
      <strong>${communityCount}</strong>
      <small>Community</small>
      </div>
      
      </div>
      
      <div class="admin-user-toolbar admin-group-toolbar">

        <input
          id="adminGroupSearch"
          type="search"
          placeholder="Search group name..."
          autocomplete="off"
        >

        ${
          access.can_create_official_groups
            ? `
              <button
                class="settings-button admin-create-official-button"
                data-action="admin-create-official-group"
              >
                + Official Group
              </button>
            `
            : ""
        }

        <select id="adminGroupFilter">
          <option value="all">All groups</option>
          <option value="official">Official groups</option>
          <option value="verified_business">Verified Business groups</option>
          <option value="community">Community groups</option>
        </select>

      </div>
      
      </div>
      
      <div class="admin-management-results" id="adminGroupList"></div>
      
      `;

      const searchInput =
        document.getElementById("adminGroupSearch");

      const filterInput =
        document.getElementById("adminGroupFilter");

      const groupList =
        document.getElementById("adminGroupList");

      function displayGroups() {

        const query = String(
          searchInput.value || ""
        ).trim().toLowerCase();

        const filter = filterInput.value;

        const filtered = groups.filter(group => {

          const name = String(
            group.name || ""
          ).toLowerCase();

          const matchesSearch =
            name.includes(query);

          const matchesFilter =
            filter === "all" ||
            (filter === "official" &&
              group.is_official === true) ||
            (filter === "verified_business" &&
              group.is_verified_business === true) ||
            (filter === "community" &&
              group.is_official !== true &&
              group.is_verified_business !== true);

          return matchesSearch && matchesFilter;

        });

        groupList.innerHTML = filtered.length

          ? filtered.map(group => {

              const categories = Array.isArray(group.category)
                ? group.category.join(", ")
                : String(group.category || "Uncategorised");

              return `

                <div class="admin-group-card">

                  <div class="admin-group-top">

                    <div class="admin-group-icon">
                      ${esc(group.icon || "💬")}
                    </div>

                    <div class="admin-group-info">

                      <strong>
                        ${esc(group.name || "Unnamed group")}
                      </strong>

                      <span class="admin-group-type ${
                        group.is_official === true
                          ? "official"
                          : group.is_verified_business === true
                          ? "verified-business"
                          : "community"
                      }">
                        ${group.is_official === true
                          ? "Official"
                          : group.is_verified_business === true
                          ? "Verified Business"
                          : "Community"}
                      </span>

                    </div>

                  </div>

                  <div class="admin-group-details">

                    <p>
                      Category: ${esc(categories)}
                    </p>

                    <p>
                      Members: ${Number(group.members_count || 0)}
                    </p>

                    <p>
                      Join mode: ${esc(group.join_mode || "open")}
                    </p>

                    <p>
                      Created: ${
                        group.created_at
                          ? esc(new Date(group.created_at).toLocaleDateString())
                          : "Unknown"
                      }
                    </p>

                    <p class="admin-group-id">
                      Group ID: ${esc(group.id || "")}
                    </p>

                  </div>

                  ${
                    access.can_create_official_groups
                      ? `
                        <button
                          class="settings-button"
                          data-action="admin-update-group-verification"
                          data-verification-type="official"
                          data-enabled="${group.is_official ? "false" : "true"}"
                          data-group-id="${esc(group.id || "")}"
                          data-group-name="${esc(group.name || "Unnamed group")}"
                        >
                          ${group.is_official ? "Remove Official Status" : "Verify as Official"}
                        </button>
                      `
                      : ""
                  }

                  ${
                    access.can_create_verified_business_accounts
                      ? `
                        <button
                          class="settings-button"
                          data-action="admin-update-group-verification"
                          data-verification-type="business"
                          data-enabled="${group.is_verified_business ? "false" : "true"}"
                          data-group-id="${esc(group.id || "")}"
                          data-group-name="${esc(group.name || "Unnamed group")}"
                        >
                          ${group.is_verified_business ? "Remove Business Verification" : "Verify Business"}
                        </button>
                      `
                      : ""
                  }

                  ${
                    access.can_delete_groups
                      ? `
                        <button
                          class="settings-button admin-delete-group-button"
                          data-action="admin-delete-group"
                          data-group-id="${esc(group.id || "")}"
                          data-group-name="${esc(group.name || "Unnamed group")}"
                        >
                          Delete Group
                        </button>
                      `
                      : ""
                  }

                </div>

              `;

            }).join("")

          : `
            <div class="section-note">
              No matching groups found.
            </div>
          `;

      }

      searchInput.addEventListener(
        "input",
        displayGroups
      );

      filterInput.addEventListener(
        "change",
        displayGroups
      );

      displayGroups();

      return;
    }

    if (section === "administrators") {

      const result = await callSimpoAdmin(
        "admin_list_administrators"
      );

      const administrators = safeArray(
        result.administrators
      );

      container.innerHTML = `
        <div class="admin-management-head">
          <div class="admin-management-title">
            <div class="section-title">
              Administrators Directory
            </div>

            <div class="section-note">
              View all active and inactive administrator accounts and their assigned duties.
            </div>
          </div>
        </div>

        <div class="admin-management-filters">
          <input
            type="search"
            id="adminAdministratorSearch"
            placeholder="Search by name, email or role..."
            autocomplete="off"
          >
        </div>

        <div class="admin-management-results"
          id="adminAdministratorList">

          ${
            administrators.length
              ? administrators.map(admin => {

                  const profile = admin.profile || {};

                  const duties = [
                    [
                      "Block / Unblock Users",
                      admin.can_block_users
                    ],
                    [
                      "Create Official Groups",
                      admin.can_create_official_groups
                    ],
                    [
                      "Create / Verify Business Accounts",
                      admin.can_create_verified_business_accounts
                    ],
                    [
                      "Review Reports",
                      admin.can_review_reports
                    ]
                  ];

                  const isSuperAdmin =
                    admin.role === "super_admin";

                  const assignedDuties = isSuperAdmin
                    ? duties.map(duty => duty[0])
                    : duties
                        .filter(duty => duty[1] === true)
                        .map(duty => duty[0]);

                  const searchText = [
                    profile.name || "",
                    profile.email || "",
                    admin.role || "",
                    admin.status || ""
                  ].join(" ").toLowerCase();

                  return `
                    <article
                      class="admin-user-card admin-permission-card"
                      data-admin-search="${esc(searchText)}"
                    >

                      <div class="admin-user-avatar">
                        🛡️
                      </div>

                      <div class="admin-user-info">

                        <strong>
                          ${esc(profile.name || "Administrator")}
                        </strong>

                        <p>
                          ${esc(profile.email || "Email unavailable")}
                        </p>

                        <small>
                          Role:
                          ${esc(
                            String(admin.role || "admin")
                              .replaceAll("_", " ")
                          )}
                        </small>

                        <span class="admin-user-status ${
                          admin.status === "active"
                            ? "allowed"
                            : "blocked"
                        }">
                          ${esc(admin.status || "unknown")}
                        </span>

                        <button
                          type="button"
                          class="settings-button"
                          data-admin-open-workspace
                          data-admin-user-id="${esc(admin.user_id || "")}"
                        >
                          View Workspace
                        </button>

                        <div class="admin-permission-list">

                          <strong>Assigned Duties</strong>

                          ${
                            assignedDuties.length
                              ? assignedDuties.map(duty => `
                                  <div class="admin-permission-row">
                                    <span>✓</span>
                                    <span>${esc(duty)}</span>
                                  </div>
                                `).join("")
                              : `
                                  <small>
                                    No additional duties assigned.
                                  </small>
                                `
                          }

                        </div>

                      </div>

                    </article>
                  `;

                }).join("")
              : `
                <div class="section-note">
                  No administrators found.
                </div>
              `
          }

        </div>
      `;

      const workspaceButtons = container.querySelectorAll(
        "[data-admin-open-workspace]"
      );

      workspaceButtons.forEach(button => {

        button.addEventListener("click", () => {

          renderAdminAdministratorWorkspace(
            button.dataset.adminUserId,
            container
          );

        });

      });

      const searchInput = container.querySelector(
        "#adminAdministratorSearch"
      );

      const adminCards = container.querySelectorAll(
        "[data-admin-search]"
      );

      searchInput?.addEventListener("input", () => {

        const query = searchInput.value
          .trim()
          .toLowerCase();

        adminCards.forEach(card => {

          const matches =
            card.dataset.adminSearch.includes(query);

          card.style.display = matches ? "" : "none";

        });

      });

      return;
    }

    if (section === "settings") {

      const result = await callSimpoAdmin(
        "admin_list_administrators"
      );

      const administrators = safeArray(
        result.administrators
      );

      const permissions = [
        {
          key: "can_block_users",
          label: "Block / Unblock Users"
        },
        {
          key: "can_create_official_groups",
          label: "Create Official Groups"
        },
        {
          key: "can_create_verified_business_accounts",
          label: "Create / Verify Business Accounts"
        },
        {
          key: "can_review_reports",
          label: "Review Reports"
        }
      ];

      container.innerHTML = `
        <div class="admin-management-head">
          <div class="admin-management-title">
            <div class="section-title">
              Administrator Permissions
            </div>
            <div class="section-note">
              Grant or revoke responsibilities assigned to administrators.
            </div>
          </div>
        </div>

<div class="admin-user-card" style="margin-bottom:18px;">
  <strong>Add Administrator</strong>
  <p class="section-note">
    Enter an existing SimpoChat member's email and choose their administrator role.
  </p>

  <form id="adminAddAdministratorForm">
    <input
      type="email"
      id="adminNewAdministratorEmail"
      placeholder="Member email address"
      required
    >

    <div style="margin-top:12px;">
      <label for="adminNewAdministratorRole">
        Administrator Role
      </label>

      <select
        id="adminNewAdministratorRole"
        class="settings-input"
        style="width:100%;margin-top:6px;"
      >
        <option value="admin">Admin</option>
        <option value="super_admin">Super Admin</option>
      </select>
    </div>

    <div
      id="adminNewSuperAdminNote"
      class="section-note"
      hidden
      style="margin-top:10px;"
    >
      Super Admin receives all administrator permissions automatically.
    </div>

    <div
      id="adminNewPermissionList"
      class="admin-permission-list"
      style="margin-top:12px;"
    >
      <label class="admin-permission-row">
        <input type="checkbox" name="adminNewPermission" value="can_block_users">
        Block / Unblock Users
      </label>

      <label class="admin-permission-row">
        <input type="checkbox" name="adminNewPermission" value="can_create_official_groups">
        Create Official Groups
      </label>

      <label class="admin-permission-row">
        <input type="checkbox" name="adminNewPermission" value="can_create_verified_business_accounts">
        Create / Verify Business Accounts
      </label>

      <label class="admin-permission-row">
        <input type="checkbox" name="adminNewPermission" value="can_review_reports">
        Review Reports
      </label>
    </div>

    <button type="submit" class="settings-button" style="margin-top:14px;">
      Add Administrator
    </button>
  </form>
</div>

        <div class="admin-management-results">
          ${
            administrators.length
              ? administrators.map(admin => {
                  const profile = admin.profile || {};
                  const isSuperAdmin =
                    admin.role === "super_admin";

                  return `
                    <article class="admin-user-card">
                      <div class="admin-user-avatar">
                        🛡️
                      </div>

                      <div class="admin-user-info">
                        <strong>
                          ${esc(profile.name || "Administrator")}
                        </strong>

                        <p>
                          ${esc(profile.email || "Email unavailable")}
                        </p>

                        <small>
                          ${esc(
                            String(admin.role || "admin")
                              .replaceAll("_", " ")
                          )}
                        </small>

                        <div class="admin-permission-list">
                          <strong>Assigned Duties</strong>

                          ${permissions.map(permission => {
                            const enabled =
                              isSuperAdmin ||
                              admin[permission.key] === true;

                            return `
                              <div class="admin-permission-row">
                                <span>
                                  ${esc(permission.label)}
                                </span>

                                ${
                                  isSuperAdmin
                                    ? `<strong>Always active</strong>`
                                    : `
                                      <button
                                        type="button"
                                        class="settings-button"
                                        data-admin-permission
                                        data-admin-user-id="${esc(admin.user_id)}"
                                        data-permission="${permission.key}"
                                        data-enabled="${enabled ? "false" : "true"}"
                                      >
                                        ${enabled ? "Revoke" : "Grant"}
                                      </button>
                                    `
                                }
                              </div>
                            `;
                          }).join("")}
                        </div>
                      </div>
                    </article>
                  `;
                }).join("")
              : `<div class="section-note">No administrators found.</div>`
          }
        </div>
      `;


const addAdministratorForm = container.querySelector(
  "#adminAddAdministratorForm"
);

const administratorRoleSelect = container.querySelector(
  "#adminNewAdministratorRole"
);

const permissionList = container.querySelector(
  "#adminNewPermissionList"
);

const superAdminNote = container.querySelector(
  "#adminNewSuperAdminNote"
);

// Show or hide permission choices based on the selected role.
administratorRoleSelect?.addEventListener("change", () => {
  const isSuperAdmin =
    administratorRoleSelect.value === "super_admin";

  permissionList.hidden = isSuperAdmin;
  superAdminNote.hidden = !isSuperAdmin;
});

addAdministratorForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const email = container.querySelector(
    "#adminNewAdministratorEmail"
  )?.value.trim().toLowerCase();

  const role = administratorRoleSelect?.value || "admin";

  const submitButton = addAdministratorForm.querySelector(
    'button[type="submit"]'
  );

  const permissions = role === "super_admin"
    ? []
    : Array.from(
        addAdministratorForm.querySelectorAll(
          'input[name="adminNewPermission"]:checked'
        )
      ).map(input => input.value);

  if (!email) return;

  submitButton.disabled = true;
  submitButton.textContent = "Adding...";

  try {
    await callSimpoAdmin("admin_add_administrator", {
      email,
      role,
      permissions
    });

    alert(
      role === "super_admin"
        ? "Super Admin appointed successfully."
        : "Administrator added successfully."
    );

    await renderAdminSection("settings");

  } catch (error) {
    alert(error.message || "Unable to add administrator.");

    submitButton.disabled = false;
    submitButton.textContent = "Add Administrator";
  }
});

      container.querySelectorAll(
        "[data-admin-permission]"
      ).forEach(button => {

        button.addEventListener("click", async () => {

          const userId = button.dataset.adminUserId;
          const permission = button.dataset.permission;
          const enabled = button.dataset.enabled === "true";

          button.disabled = true;

          try {

            await callSimpoAdmin(
              "admin_set_permission",
              {
                user_id: userId,
                permission,
                enabled
              }
            );

            await renderAdminSection("settings");

          } catch (error) {

            alert(
              error.message ||
              "Unable to update administrator permission."
            );

            button.disabled = false;

          }

        });

      });

      return;
    }

    const messages = {
      administrators:
        "Administrator account management will be connected here.",
      activity:
        "Administrative activity records will appear here.",
      settings:
        "Platform administration settings will appear here."
    };

    container.textContent =
      messages[section] ||
      "This section is being prepared.";

  } catch (error) {

    const container =
      document.getElementById(
        "admin-section-content"
      );

    if (container) {
      container.textContent =
        error.message || "Unable to load this section.";
    }

  }
}

/* LOAD ADMIN REPORTS */

async function renderAdminReports(filter = "all") {

  setHeader(
    "SimpoChat Administration",
    "Reports management"
  );

  screen.innerHTML = `

    <div class="settings-page">

      <section class="settings-section">

        <div class="section-title">
          Administration
        </div>

        <div class="section-note">
          Manage reports submitted by SimpoChat members.
        </div>

        <div id="admin-report-stats">
          Loading statistics...
        </div>

      </section>


      <section class="settings-section">

        <div class="section-title">
          Reports
        </div>

        <div class="theme-options">

          ${[
            ["all", "All"],
            ["pending", "Pending"],
            ["under_review", "Under Review"],
            ["resolved", "Resolved"],
            ["dismissed", "Dismissed"]
          ].map(([value, label]) => `

            <button
              class="theme-option ${filter === value ? "selected" : ""}"
              data-action="admin-report-filter"
              data-status="${value}"
            >
              ${label}
            </button>

          `).join("")}

        </div>

        <div id="admin-report-list">
          Loading reports...
        </div>

      </section>

    </div>

  `;

  try {

    /* VERIFY ADMIN SESSION */

    const access = await callSimpoAdmin(
      "admin_status"
    );

    if (!access.is_admin || !access.role) {
      window.SIMPOCHAT_ADMIN = null;

      throw new Error(
        "Administrator access is not active."
      );
    }

    window.SIMPOCHAT_ADMIN = {
      role: access.role,
      user: access.user
    };


    /* FETCH REPORTS */

    const result = await callSimpoAdmin(
      "admin_list_reports"
    );

    const reports = result.reports || [];

    const counts = {
      all: reports.length,
      pending: reports.filter(
        r => r.status === "pending"
      ).length,
      under_review: reports.filter(
        r => r.status === "under_review"
      ).length,
      resolved: reports.filter(
        r => r.status === "resolved"
      ).length,
      dismissed: reports.filter(
        r => r.status === "dismissed"
      ).length
    };


    const stats = document.getElementById(
      "admin-report-stats"
    );

    stats.innerHTML = `

      <div class="theme-options">

        <div class="theme-option">
          Total: ${counts.all}
        </div>

        <div class="theme-option">
          Pending: ${counts.pending}
        </div>

        <div class="theme-option">
          Under review: ${counts.under_review}
        </div>

        <div class="theme-option">
          Resolved: ${counts.resolved}
        </div>

        <div class="theme-option">
          Dismissed: ${counts.dismissed}
        </div>

      </div>

    `;


    /* FILTER REPORTS */

    const visibleReports =
      filter === "all"
        ? reports
        : reports.filter(
            r => r.status === filter
          );


    const list = document.getElementById(
      "admin-report-list"
    );

    if (!visibleReports.length) {

      list.innerHTML = `
        <p class="section-note">
          No reports found in this category.
        </p>
      `;

      return;
    }


    /* DISPLAY REPORTS */

    list.innerHTML = visibleReports.map(report => `

      <article
        class="settings-section admin-report-card"
        data-report-id="${esc(report.id)}"
      >

        <div class="section-title">
          ${report.report_type === "person"
            ? "Member Report"
            : "Group Report"}
        </div>

        <p>
          <strong>Reported:</strong>
          ${esc(
            report.report_type === "person"
              ? report.reported_user_name
              : report.group_name
          )}
        </p>

        <p>
          <strong>Group:</strong>
          ${esc(report.group_name)}
        </p>

        <p>
          <strong>Reason:</strong>
          ${esc(report.reason.replaceAll("_", " "))}
        </p>

        <p>
          <strong>Reporter:</strong>
          ${esc(report.reporter_name)}
        </p>

        <p>
          <strong>Email:</strong>
          ${esc(report.reporter_email || "Unavailable")}
        </p>

        <p>
          <strong>Description:</strong>
        </p>

        <p>${esc(report.description)}</p>

        ${report.evidence_url ? `

          <a
            href="${esc(report.evidence_url)}"
            target="_blank"
            rel="noopener noreferrer"
          >
            View Evidence
          </a>

        ` : ""}

        <p>
          <strong>Current status:</strong>
          ${esc(report.status)}
        </p>

        <label>Update status</label>

        <select class="form-input admin-status-select">

          ${[
            ["pending", "Pending"],
            ["under_review", "Under Review"],
            ["resolved", "Resolved"],
            ["dismissed", "Dismissed"]
          ].map(([value, label]) => `

            <option
              value="${value}"
              ${report.status === value ? "selected" : ""}
            >
              ${label}
            </option>

          `).join("")}

        </select>

        <label>Administrator notes</label>

        <textarea
          class="form-input admin-report-notes"
          rows="3"
          maxlength="3000"
          placeholder="Record your findings and decision..."
        >${esc(report.admin_notes || "")}</textarea>

        <button
          class="primary-btn"
          data-action="admin-report-save"
          data-report-id="${esc(report.id)}"
        >
          Save Review
        </button>

      </article>

    `).join("");


  } catch (error) {

    console.error(
      "Admin dashboard error:",
      error
    );

    const list = document.getElementById(
      "admin-report-list"
    );

    if (list) {
      list.textContent = error.message;
    }

  }

}


/* SAVE REPORT REVIEW */

async function saveSimpoAdminReport(button) {

  const card = button.closest(
    ".admin-report-card"
  );

  if (!card) return;

  button.disabled = true;
  button.textContent = "Saving...";

  try {

    await callSimpoAdmin(
      "admin_update_report",
      {
        report_id: card.dataset.reportId,

        status: card.querySelector(
          ".admin-status-select"
        ).value,

        admin_notes: card.querySelector(
          ".admin-report-notes"
        ).value
      }
    );
     
     await renderAdminReports(
        state.adminReportFilter || "all"
     );

  } catch (error) {

    alert(error.message);

    button.disabled = false;
    button.textContent = "Save Review";

  }

}


/* =========================================================
   SIMPOCHAT ADMIN — MAIN DASHBOARD
   ========================================================= */

async function renderAdminDashboard() {

  setHeader(
    "SIMPOCHAT ADMIN",
    "Platform administration"
  );

  screen.innerHTML = `

    <div class="settings-page admin-dashboard">

      <section class="settings-section">

        <div class="section-title">
          Platform Overview
        </div>

        <div class="section-note">
          Monitor SimpoChat platform activity and membership.
        </div>

        <div id="admin-overview-stats">
          Loading platform statistics...
        </div>

      </section>


      <section class="settings-section">

        <div class="section-title">
          Administration
        </div>

        <div class="section-note">
          Select an area to manage.
        </div>

        <div class="admin-navigation">

          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="dashboard">

            <span class="admin-nav-icon">📊</span>
            <strong>Dashboard</strong>
            <small>Platform overview and statistics</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="users">

            <span class="admin-nav-icon">👥</span>
            <strong>Users</strong>
            <small>Profiles, access and user management</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="groups">

            <span class="admin-nav-icon">💬</span>
            <strong>Groups</strong>
            <small>Create official groups and manage all groups</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="reports">

            <span class="admin-nav-icon">🚩</span>
            <strong>Reports</strong>
            <small>Review complaints and reported content</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="administrators">

            <span class="admin-nav-icon">🛡️</span>
            <strong>Administrators</strong>
            <small>Admin accounts and permissions</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="activity">

            <span class="admin-nav-icon">📋</span>
            <strong>Activity Logs</strong>
            <small>Record administrative actions</small>

          </button>


          <button class="admin-nav-card"
            data-action="admin-section"
            data-section="settings">

            <span class="admin-nav-icon">⚙️</span>
            <strong>Settings</strong>
            <small>Platform-wide administrative settings</small>

          </button>

        </div>

      </section>

    </div>

  `;


  try {

    const access = await callSimpoAdmin(
      "admin_status"
    );

    if (!access.is_admin || !access.role) {
      throw new Error(
        "Administrator access is not active."
      );
    }

    window.SIMPOCHAT_ADMIN = {
      role: access.role,
      user: access.user
    };

    if (access.role !== "super_admin") {
      document
         .querySelectorAll(
            '.admin-nav-card[data-section="settings"]'
         )
         .forEach(card => card.remove());
    }

    const result = await callSimpoAdmin(
      "admin_overview"
    );

    const o = result.overview || {};

    const stats = document.getElementById(
      "admin-overview-stats"
    );

    if (!stats) return;

    const cards = [
      ["Users", o.users_total, "👥"],
      ["Allowed", o.users_allowed, "✅"],
      ["Blocked", o.users_blocked, "🚫"],
      ["Groups", o.groups_total, "💬"],
      ["Official Groups", o.official_groups, "⭐"],
      ["Reports", o.reports_total, "🚩"],
      ["Pending Reports", o.reports_pending, "⏳"],
      ["Administrators", o.active_administrators, "🛡️"]
    ];

    stats.innerHTML = `

      <div class="admin-overview-grid">

        ${cards.map(([label, value, icon]) => `

          <div class="admin-stat-card">

            <span>${icon}</span>

            <strong>${Number(value || 0).toLocaleString()}</strong>

            <small>${label}</small>

          </div>

        `).join("")}

      </div>

    `;

  } catch (error) {

    console.error(
      "Admin overview error:",
      error
    );

    window.SIMPOCHAT_ADMIN = null;

    state.screen = "settings";
    saveState();
    render();

    alert(
      error.message ||
      "Administrator access is no longer active."
    );

  }

}


/* ---------------------------------------------------------
   SIMPOCHAT LOCATION SETTINGS
   --------------------------------------------------------- */

let simpoLocationResults = [];
let selectedSimpoLocation = null;
let simpoLocationSearchTimer = null;


function initializeSimpoLocationSettings() {

  const user = state.currentUser || {};

  const nameDisplay =
    document.getElementById("simpoLocationName");

  const timezoneDisplay =
    document.getElementById("simpoLocationTimezone");

  const lockMessage =
    document.getElementById("simpoLocationLockMessage");

  const searchInput =
    document.getElementById("simpoLocationSearch");

  const saveButton =
    document.getElementById("simpoSaveLocation");

  const suggestions =
    document.getElementById("simpoLocationSuggestions");

  if (
    !nameDisplay ||
    !timezoneDisplay ||
    !lockMessage ||
    !searchInput ||
    !saveButton ||
    !suggestions
  ) {
    return;
  }

  nameDisplay.textContent =
    user.locationName || "None";

  timezoneDisplay.textContent =
    user.timezone || "";

  selectedSimpoLocation = null;
  simpoLocationResults = [];

  saveButton.disabled = true;

  const lockUntil =
    getLocationChangeAllowedAt();

  const isLocked =
    Boolean(user.locationName) &&
    lockUntil > Date.now();

  if (isLocked) {

    searchInput.disabled = true;

    lockMessage.textContent =
      "You can change your location after " +
      new Date(lockUntil).toLocaleString(
        undefined,
        {
          dateStyle: "medium",
          timeStyle: "short"
        }
      ) +
      ". This follows your current location's local time.";

  } else {

    searchInput.disabled = false;

    lockMessage.textContent =
      user.locationName
        ? "You can now change your location."
        : "Select your location to activate posting.";

  }


  searchInput.addEventListener(
    "input",
    () => {

      clearTimeout(simpoLocationSearchTimer);

      const query =
        searchInput.value.trim();

      selectedSimpoLocation = null;
      saveButton.disabled = true;
      suggestions.innerHTML = "";

      if (query.length < 2) {
        return;
      }

      suggestions.innerHTML =
        '<div class="section-note">Searching locations...</div>';

      simpoLocationSearchTimer =
        setTimeout(
          () => searchSimpoLocations(query),
          450
        );

    }
  );


  suggestions.addEventListener(
    "click",
    event => {

      const button =
        event.target.closest(
          "[data-simpo-location-index]"
        );

      if (!button) return;

      chooseSimpoLocation(
        Number(button.dataset.simpoLocationIndex)
      );

    }
  );


  saveButton.addEventListener(
    "click",
    saveSimpoLocation
  );

}


async function searchSimpoLocations(query) {

  const suggestions =
    document.getElementById(
      "simpoLocationSuggestions"
    );

  if (!suggestions) return;

  try {

    const url =
      "https://photon.komoot.io/api/?limit=8&q=" +
      encodeURIComponent(query);

    const response =
      await fetch(url);

    if (!response.ok) {
      throw new Error("Location search failed.");
    }

    const data =
      await response.json();

    simpoLocationResults =
      (data.features || [])
        .filter(feature =>
          Array.isArray(feature.geometry?.coordinates) &&
          feature.properties
        )
        .map(feature => {

          const properties =
            feature.properties;

          const parts = [
            properties.name,
            properties.city,
            properties.state,
            properties.country
          ].filter(Boolean);

          return {
            name: [...new Set(parts)].join(", "),
            latitude:
              feature.geometry.coordinates[1],
            longitude:
              feature.geometry.coordinates[0]
          };

        })
        .filter(location => location.name)
        .filter((location, index, array) =>
          array.findIndex(item =>
            item.name === location.name
          ) === index
        );

    if (!simpoLocationResults.length) {

      suggestions.innerHTML =
        '<div class="section-note">No matching locations found. Try another search.</div>';

      return;
    }

    suggestions.innerHTML =
      simpoLocationResults.map(
        (location, index) => `
          <button
            type="button"
            class="menu-item"
            data-simpo-location-index="${index}"
            style="text-align:left;"
          >
            <div class="menu-icon">📍</div>
            <div>
              <strong>${esc(location.name)}</strong>
              <span>Choose this location</span>
            </div>
          </button>
        `
      ).join("");

  } catch (error) {

    console.error(
      "SimpoChat location search:",
      error
    );

    suggestions.innerHTML =
      '<div class="section-note">Unable to search locations right now. Please try again.</div>';

  }

}


async function chooseSimpoLocation(index) {

  const location =
    simpoLocationResults[index];

  const suggestions =
    document.getElementById(
      "simpoLocationSuggestions"
    );

  const saveButton =
    document.getElementById(
      "simpoSaveLocation"
    );

  if (!location || !suggestions || !saveButton) {
    return;
  }

  selectedSimpoLocation = null;
  saveButton.disabled = true;

  suggestions.innerHTML =
    '<div class="section-note">Detecting time zone...</div>';

  try {

    const url =
      "https://timeapi.io/api/TimeZone/coordinate" +
      "?latitude=" +
      encodeURIComponent(location.latitude) +
      "&longitude=" +
      encodeURIComponent(location.longitude);

    const response =
      await fetch(url);

    if (!response.ok) {
      throw new Error("Time zone detection failed.");
    }

    const data =
      await response.json();

    const timezone =
      data.timeZone ||
      data.timeZoneId ||
      data.timezone ||
      "";

    if (!timezone) {
      throw new Error("No time zone was returned.");
    }

    // Confirm that the browser recognizes this time zone.
    new Intl.DateTimeFormat(
      "en-US",
      { timeZone: timezone }
    ).format(new Date());

    selectedSimpoLocation = {
      name: location.name,
      timezone
    };
   
     suggestions.innerHTML = `
       <div class="simpo-location-selected">
          <div class="simpo-location-selected-title">
             <span>✓</span>
             <strong>${esc(location.name)}</strong>
          </div>
          <div class="simpo-location-selected-timezone">
             Detected time zone:
             <strong>${esc(timezone)}</strong>
          </div>
        </div>
     `;

    saveButton.disabled = false;

  } catch (error) {

    console.error(
      "SimpoChat time zone detection:",
      error
    );

    selectedSimpoLocation = null;

    suggestions.innerHTML =
      '<div class="section-note">Could not detect the time zone. Please select another location or try again later.</div>';

  }

}


async function saveSimpoLocation() {

  if (!selectedSimpoLocation) {
    alert("Please select a location first.");
    return;
  }

  const saveButton =
    document.getElementById(
      "simpoSaveLocation"
    );

  if (!saveButton) return;

  saveButton.disabled = true;
  saveButton.textContent = "Saving...";

  try {

    const result =
      await simpoChatPostRequest(
        "update_location",
        {
          location_name:
            selectedSimpoLocation.name,

          timezone:
            selectedSimpoLocation.timezone
        }
      );

    const savedUser =
      result.user || {};

    state.currentUser.locationName =
      savedUser.location_name ||
      selectedSimpoLocation.name;

    state.currentUser.timezone =
      savedUser.timezone ||
      selectedSimpoLocation.timezone;

    state.currentUser.locationUpdatedAt =
      savedUser.location_updated_at ||
      new Date().toISOString();

    selectedSimpoLocation = null;

    saveState();

    alert("Your location has been saved.");

    render();

  } catch (error) {

    console.error(
      "SimpoChat save location:",
      error
    );

    alert(
      error.message ||
      "Unable to save your location."
    );

    saveButton.disabled = false;
    saveButton.textContent = "Save Location";

  }

}


/* ---------------------------------------------------------
   SETTINGS / PROFILE
   --------------------------------------------------------- */

function renderSettings() {

  setHeader(
    "Settings",
    "Profile and appearance"
  );


  const user =
    state.currentUser;


  screen.innerHTML = `

    <div class="settings-page">


      <!-- PROFILE -->

      <section class="settings-section">

        <div class="settings-profile">

          <div
          class="profile-avatar"
          style="--h:${user.hue}"
          >
          ${
             user.avatarImage
             ? `
             <img
             src="${esc(user.avatarImage)}"
             alt="Profile photo"
             >
             `
             : `
             ${esc(
                user.avatar ||
                user.name
                ?.charAt(0)
                ?.toUpperCase() ||
                "?"
             )}
             `
          }
          
          </div>


          <div>

            <h2>
              ${esc(user.name)}
            </h2>

            <p>
              ${esc(user.email)}
            </p>

            <div class="profile-occupation-display">
            ${(Array.isArray(user.occupation)
               ? user.occupation
               : user.occupation
               ? [user.occupation]
               : []
              ).map(value => {
                 const occupations = {
                    "Married": ["👩‍❤️‍👨", "Married"],
                    "Working": ["💼", "Working / Employed"],
                    "Student": ["🎓", "Student"],
                    "Entrepreneur": ["🚀", "Entrepreneur"],
                    "Self-employed": ["🏢", "Self-employed"],
                    "Freelancer": ["💻", "Freelancer"],
                    "Unemployed": ["🔍", "Unemployed"],
                    "Single": ["💖", "Single"],
                    "Retired": ["🏖️", "Retired"],
                    "Other": ["✨", "Other"],
                    "Prefer not to say": ["🤐", "Prefer not to say"]
                 };
                 
                 const [emoji, label] =
                    occupations[value] || ["•", value];
                 
                 return `
                 <span class="occupation-chip">
                 <span class="occupation-emoji">${emoji}</span>
                 <span class="occupation-label">${esc(label)}</span>
                 </span>
                 `;
              }).join("") || "Add your occupation / status"}
              </div>
              
            </div>
              
         </div>


        <button
          class="secondary-btn"
          data-action="edit-profile"
        >
          Edit Profile
        </button>

      </section>
      

<!-- LOCATION SETTINGS -->

<section class="settings-section" id="simpoLocationSection">

  <div class="section-title">
    Location
  </div>

  <div class="section-note">
    Choose your location to activate your personal daily posting limit.
  </div>

  <div id="simpoLocationSelected"
       style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:15px 0;">

    <strong id="simpoLocationName">None</strong>

    <strong id="simpoLocationTimezone"
            style="font-weight:700;text-align:right;">
    </strong>

  </div>

  <div id="simpoLocationLockMessage"
       class="section-note"></div>

  <input
    type="search"
    id="simpoLocationSearch"
    placeholder="Search city, town or country"
    autocomplete="off"
    style="width:100%;padding:13px;border-radius:10px;"
  >

  <div id="simpoLocationSuggestions"
       style="display:grid;gap:6px;margin-top:10px;">
  </div>

  <button
    type="button"
    class="primary-btn"
    id="simpoSaveLocation"
    style="width:100%;margin-top:12px;"
    disabled
  >
    Save Location
  </button>

</section>

<!-- END LOCATION SETTINGS -->


<!-- PHONE NOTIFICATIONS -->

<section class="settings-section">

  <div class="section-title">
    Notifications
  </div>

  <div class="section-note" id="simpoPushNotificationStatus">
    Receive phone notifications when someone sends you a message.
  </div>

  <button
    type="button"
    class="simpo-notification-toggle"
    id="simpoPushNotificationsButton"
    role="switch"
    aria-checked="false"
    aria-label="Phone notifications"
    disabled
  ></button>

</section>


      <!-- APPEARANCE -->

      <section class="settings-section">

        <div class="section-title">
          Appearance
        </div>

        <div class="section-note">
          Follow your device or choose a theme.
        </div>


        <div class="theme-options">


          <button
            class="
              theme-option
              ${
                state.theme === "system"
                  ? "selected"
                  : ""
              }
            "
            data-theme-value="system"
          >
            Device
          </button>


          <button
            class="
              theme-option
              ${
                state.theme === "light"
                  ? "selected"
                  : ""
              }
            "
            data-theme-value="light"
          >
            Light
          </button>


          <button
            class="
              theme-option
              ${
                state.theme === "dark"
                  ? "selected"
                  : ""
              }
            "
            data-theme-value="dark"
          >
            Dark
          </button>


        </div>

      </section>

<!-- ADMINISTRATION -->
<section id="simpoAdminSettingsSection" class="settings-section" hidden>

  <div class="section-title">
    Administration
  </div>

  <div id="simpoAdminAccessActions"></div>

</section>


      <!-- INFORMATION -->

      <section class="settings-section">

        <button
          class="menu-item"
          data-action="about"
        >

          <div class="menu-icon">
            ⓘ
          </div>

          <div>

            <strong>
              About SimpoChat
            </strong>

            <span>
              Group communication platform.
            </span>

          </div>

        </button>

      </section>


    </div>

  `;

initializeSimpoLocationSettings();
initializeSimpoPushNotifications();
   
  /*
   * Theme controls
   */

  document
    .querySelectorAll(
      "[data-theme-value]"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          state.theme =
            button.dataset.themeValue;

          saveState();

          applyTheme();

          renderSettings();

        }
      );

    });
   
  void refreshSimpoAdminAccessControls();

}

async function refreshSimpoAdminAccessControls() {
  const section = document.getElementById("simpoAdminSettingsSection");
  const container = document.getElementById("simpoAdminAccessActions");

  if (!section || !container) return;

  section.hidden = true;
  container.innerHTML = "";
  delete window.SIMPOCHAT_ADMIN;

  const memberId = String(state.currentUser?.id || "").trim();
  const memberEmail = String(state.currentUser?.email || "")
    .trim()
    .toLowerCase();

  if (!memberId || !memberEmail) return;

  try {
    // First check whether this member has an active appointment.
    const previewResponse = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify({
        action: "admin_access_preview",
        user_id: memberId,
        email: memberEmail
      })
    });

    const preview = await previewResponse.json();

    if (!previewResponse.ok || preview.is_admin !== true) {
      return;
    }

    // Only appointed members can see this section.
    section.hidden = false;

    const showAdministratorAccess = (message) => {
      container.innerHTML = `
        <button class="menu-item" data-action="admin-login">
          <div class="menu-icon">🛡️</div>
          <div>
            <strong>Administrator Access</strong>
            <span>${esc(message)}</span>
          </div>
        </button>
      `;
    };

    if (!simpoAdminAuth) {
      showAdministratorAccess(
        "Administrator email verification is unavailable."
      );
      return;
    }

    const { data, error } =
      await simpoAdminAuth.auth.getSession();

    if (error) throw error;

    const session = data?.session;
    const sessionEmail = String(session?.user?.email || "")
      .trim()
      .toLowerCase();

    if (
      !session?.access_token ||
      !session?.user?.email_confirmed_at ||
      sessionEmail !== memberEmail
    ) {
      showAdministratorAccess(
        "Verify your email to continue to the administrator dashboard."
      );
      return;
    }

    // Verify the actual administrator appointment again.
    const response = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + session.access_token
      },
      body: JSON.stringify({
        action: "admin_status"
      })
    });

    const status = await response.json();

    if (!response.ok || !status.is_admin || !status.role) {
      section.hidden = true;
      container.innerHTML = "";
      return;
    }

    window.SIMPOCHAT_ADMIN = {
      role: status.role,
      user: status.user
    };

    container.innerHTML = `
      <button class="menu-item" data-action="admin-dashboard">
        <div class="menu-icon">📊</div>
        <div>
          <strong>Access Dashboard</strong>
          <span>Open your administrator dashboard.</span>
        </div>
      </button>
    `;

  } catch (error) {
    console.warn(
      "Could not refresh administrator access controls:",
      error
    );

    // Fail closed: never expose the section if appointment
    // status cannot be confirmed.
    section.hidden = true;
    container.innerHTML = "";
    delete window.SIMPOCHAT_ADMIN;
  }
}


/* =========================================
   SIMPOCHAT ADMIN MAGIC LINK
   ========================================= */

let simpoAdminEmailRequestRunning = false;

async function requestSimpoAdminMagicLink() {
  if (simpoAdminEmailRequestRunning) return;

  if (!simpoAdminAuth) {
    alert("Administrator authentication is unavailable.");
    return;
  }

  const email = String(state.currentUser?.email || "")
    .trim()
    .toLowerCase();

  if (!email) {
    alert("Your SimpoChat email address could not be found.");
    return;
  }

  simpoAdminEmailRequestRunning = true;

  try {
    const sessionResult = await simpoAdminAuth.auth.getSession();

    if (sessionResult.error) {
      throw sessionResult.error;
    }

    const existingSession = sessionResult.data?.session;

    const existingEmail = String(
      existingSession?.user?.email || ""
    ).trim().toLowerCase();

    // Existing verified session: open dashboard without another email.
    if (existingSession && existingEmail === email) {
      const statusResponse = await fetch(SIMPOCHAT_ACCESS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + existingSession.access_token
        },
        body: JSON.stringify({
          action: "admin_status"
        })
      });

      const status = await statusResponse.json();

      if (!statusResponse.ok || !status.is_admin) {
        throw new Error(
          status.message ||
          "Your administrator appointment is not active. Contact the Super Admin."
        );
      }

      window.SIMPOCHAT_ADMIN = {
        role: status.role,
        user: status.user
      };

      state.screen = "admin-dashboard";
      state.adminReportFilter = "all";

      saveState();
      render();

      return;
    }

    if (existingSession) {
      await simpoAdminAuth.auth.signOut();
    }

    // Wait 60 seconds between email requests on this device.
    const cooldownKey =
      "simpochat_admin_email_requested_" + email;

    const lastRequest = Number(
      localStorage.getItem(cooldownKey) || 0
    );

    const remaining =
      60000 - (Date.now() - lastRequest);

    if (remaining > 0) {
      alert(
        "A verification request was recently made. Please wait " +
        Math.ceil(remaining / 1000) +
        " seconds before trying again."
      );

      return;
    }

    const { error } =
      await simpoAdminAuth.auth.signInWithOtp({
        email,

        options: {
          emailRedirectTo:
            window.location.origin +
            window.location.pathname,

          shouldCreateUser: true
        }
      });

    if (error) throw error;

    localStorage.setItem(
      cooldownKey,
      String(Date.now())
    );

    alert(
      "Your administrator verification link has been sent. " +
      "Open the email on this same device to activate access."
    );

  } catch (error) {
    console.error("Admin Magic Link error:", error);

    alert(
      error.message ||
      "Unable to verify administrator access."
    );

  } finally {
    simpoAdminEmailRequestRunning = false;
  }
}


/* =========================================
   VERIFY ADMIN MAGIC LINK CALLBACK
   ========================================= */

async function handleSimpoAdminMagicLinkCallback() {

  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");

  if (!code || !simpoAdminAuth) return;

  try {
    const { data, error } = await simpoAdminAuth.auth.exchangeCodeForSession(code);
    if (error) throw error;

    const email = String(data.user?.email || "").trim().toLowerCase();
    const memberEmail = String(state.currentUser?.email || "").trim().toLowerCase();

    if (!email || email !== memberEmail) {
      throw new Error("The verified email does not match your current SimpoChat account.");
    }

    const sessionResult = await simpoAdminAuth.auth.getSession();
    const session = sessionResult.data?.session;

    if (!session?.access_token) {
      throw new Error("Unable to establish your administrator session.");
    }

    const sendAdminAction = async action => {
      const response = await fetch(SIMPOCHAT_ACCESS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + session.access_token
        },
        body: JSON.stringify({ action })
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.message || "Administrator verification failed.");
      }

      return result;
    };

    let result = await sendAdminAction("admin_status");

    if (!result.is_admin) {
      if (email !== SIMPOCHAT_ADMIN_EMAIL) {
        throw new Error("Your email is verified, but you have not been appointed as an administrator by the Super Admin.");
      }

      result = await sendAdminAction("admin_bootstrap");
    }

    if (!result.is_admin || !result.role) {
      throw new Error("Your administrator appointment could not be confirmed.");
    }

    window.SIMPOCHAT_ADMIN = {
      role: result.role,
      user: result.user
    };

    alert("Administrator email verified successfully. Your role is " + result.role + ".");

    state.screen = "admin-dashboard";
    state.adminReportFilter = "all";
    saveState();
    render();

  } catch (error) {
    console.error("Admin verification failed:", error);
    alert(error.message || "Administrator verification failed.");

  } finally {
    url.searchParams.delete("code");
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");

    window.history.replaceState(
      {},
      document.title,
      url.pathname + url.search + url.hash
    );
  }
}


/* ---------------------------------------------------------
   EDIT PROFILE
   --------------------------------------------------------- */

function openEditProfile() {

   let pendingProfilePhoto = null;

  const user =
    state.currentUser;


  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            Edit Profile
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <!-- PROFILE PHOTO -->
        
        
        <div class="profile-photo-editor">

          <div id="profilePhotoPreview">
            ${renderUserAvatar(
              user,
              "profile-photo-preview"
            )}
          </div>


          <input
            type="file"
            id="profilePhotoInput"
            accept="image/*"
            hidden
          >


          <button
            class="secondary-btn"
            type="button"
            data-action="choose-profile-photo"
          >
            ${
              user.avatarImage
                ? "Change Photo"
                : "Add Photo"
            }
          </button>


          ${
            user.avatarImage
              ? `
                <button
                  class="secondary-btn"
                  type="button"
                  data-action="remove-profile-photo"
                >
                  Remove Photo
                </button>
              `
              : ""
          }

        </div>


        <form id="profileForm">


          <div class="field">

            <label>
              User name
            </label>

            <input
              id="profileName"
              maxlength="60"
              value="${esc(user.name)}"
              required
            >

          </div>


          <div class="field">

            <label>
              Email
            </label>

            <input
              id="profileEmail"
              type="email"
              value="${esc(user.email)}"
              required
            >

          </div>

          <div class="field">

            <label for="profileOccupation">
              Occupation / Status
            </label>

            <select
            id="profileOccupation"
            multiple
            size="6"
            >

              <option value="">Choose your occupation / status</option>

              <option value="Student" ${(Array.isArray(user.occupation)
                                         ? user.occupation
                                         : user.occupation
                                         ? [user.occupation]
                                         : []
                                        ).includes("Student") ? "selected" : ""}>
                Student
              </option>

              <option value="Working" ${(Array.isArray(user.occupation)
                                         ? user.occupation
                                         : user.occupation
                                         ? [user.occupation]
                                         : []
                                        ).includes("Working / Employed") ? "selected" : ""}>
                Working / Employed
              </option>

              <option value="Entrepreneur" ${(Array.isArray(user.occupation)
                                              ? user.occupation
                                              : user.occupation
                                              ? [user.occupation]
                                              : []
                                             ).includes("Entrepreneur") ? "selected" : ""}>
                Entrepreneur
              </option>

              <option value="Self-employed" ${(Array.isArray(user.occupation)
                                               ? user.occupation
                                               : user.occupation
                                               ? [user.occupation]
                                               : []
                                              ).includes("Self-employed") ? "selected" : ""}>
                Self-employed
              </option>

              <option value="Freelancer" ${(Array.isArray(user.occupation)
                                            ? user.occupation
                                            : user.occupation
                                            ? [user.occupation]
                                            : []
                                           ).includes("Freelancer") ? "selected" : ""}>
                Freelancer
              </option>

              <option value="Unemployed" ${(Array.isArray(user.occupation)
                                            ? user.occupation
                                            : user.occupation
                                            ? [user.occupation]
                                            : []
                                           ).includes("Unemployed") ? "selected" : ""}>
                Unemployed
              </option>

              <option value="Married" ${(Array.isArray(user.occupation)
                                         ? user.occupation
                                         : user.occupation
                                         ? [user.occupation]
                                         : []
                                        ).includes("Married") ? "selected" : ""}>
                Married
              </option>

              <option value="Single" ${(Array.isArray(user.occupation)
                                        ? user.occupation
                                        : user.occupation
                                        ? [user.occupation]
                                        : []
                                       ).includes("Single") ? "selected" : ""}>
                Single
              </option>

              <option value="Retired" ${(Array.isArray(user.occupation)
                                         ? user.occupation
                                         : user.occupation
                                         ? [user.occupation]
                                         : []
                                        ).includes("Retired") ? "selected" : ""}" >
                Retired
              </option>

              <option value="Other" ${(Array.isArray(user.occupation)
                                       ? user.occupation
                                       : user.occupation
                                       ? [user.occupation]
                                       : []
                                      ).includes("Other") ? "selected" : ""}>
                Other
              </option>

              <option value="Prefer not to say" ${(Array.isArray(user.occupation)
                                                   ? user.occupation
                                                   : user.occupation
                                                   ? [user.occupation]
                                                   : []
                                                  ).includes("Prefer not to say") ? "selected" : ""}>
                Prefer not to say
              </option>

            </select>

            <small class="occupation-limit-hint">
              Select up to 3 occupations or statuses.
            </small>

          </div>


          <button
            class="primary-btn"
            type="submit"
          >
            Save Profile
          </button>


          <button
            class="secondary-btn"
            type="button"
            data-close
          >
            Cancel
          </button>


        </form>

      </div>

    </div>

  `;


const occupationSelect = $("#profileOccupation");

if (occupationSelect) {
  occupationSelect.addEventListener("change", () => {
    const selected = Array.from(
      occupationSelect.selectedOptions
    );

    if (selected.length > 3) {
      selected[selected.length - 1].selected = false;

      alert(
        "You can select a maximum of 3 occupations or statuses."
      );
    }
  });
}

  /*
   * PROFILE PHOTO PICKER
   */

  const photoInput =
    $("#profilePhotoInput");


  const photoPreview =
    $("#profilePhotoPreview");


  if (photoInput) {

    photoInput.addEventListener(
      "change",
      () => {

        const file =
          photoInput.files?.[0];


        if (!file) {
          return;
        }


        if (
          !file.type.startsWith(
            "image/"
          )
        ) {

          alert(
            "Please choose an image."
          );

          return;

        }


        window.simpoOpenSquarePhotoCropper(file)
          .then(croppedFile => {
            if (!croppedFile) return null;

            return simpoPrepareImageFile(croppedFile, 800, 0.72);
          })
          .then(async preparedFile => {
            if (!preparedFile) return;

            const prepared = await simpoChatPostRequest(
              "create_profile_photo_upload",
              {
                content_type: preparedFile.type,
                file_size: preparedFile.size
              }
            );

            if (!prepared.signed_url || !prepared.public_url) {
              throw new Error(
                "Supabase could not prepare the profile photo."
              );
            }

            const response = await fetch(prepared.signed_url, {
              method: "PUT",
              headers: {
                "Content-Type": preparedFile.type
              },
              body: preparedFile
            });

            if (!response.ok) {
              throw new Error("Profile photo upload failed.");
            }

            pendingProfilePhoto = prepared.public_url;

            if (photoPreview) {
              photoPreview.innerHTML = renderUserAvatar(
                {
                  ...user,
                  avatarImage: prepared.public_url
                },
                "profile-photo-preview"
              );
            }
          })
          .catch(error => {
            console.error("Profile photo upload failed:", error);
            alert(error.message || "Unable to upload profile photo.");
          });

      }
    );

  }


  /*
   * CHANGE / ADD PROFILE PHOTO
   */

  const choosePhotoButton =
    document.querySelector(
      '[data-action="choose-profile-photo"]'
    );


  if (choosePhotoButton) {

    choosePhotoButton.addEventListener(
      "click",
      () => {

        photoInput?.click();

      }
    );

  }


  /*
   * REMOVE PROFILE PHOTO
   */

  const removePhotoButton =
    document.querySelector(
      '[data-action="remove-profile-photo"]'
    );


  if (removePhotoButton) {

    removePhotoButton.addEventListener(
      "click",
      () => {

        state.currentUser.avatarImage =
          null;


        saveState();

        openEditProfile();

      }
    );

  }


  /*
   * SAVE PROFILE
   */

  const form =
    $("#profileForm");


  if (form) {

  form.addEventListener(
    "submit",
    async event => {

      event.preventDefault();


      const name =
        $("#profileName")
          ?.value
          .trim();


      const email =
        $("#profileEmail")
          ?.value
          .trim();


      const occupation = Array.from(
         $("#profileOccupation")?.selectedOptions || []
      )
         .map(option => option.value)
         .filter(Boolean)
         .slice(0, 3);

      if (!name || !email) {

        alert(
          "Complete your profile details."
        );

        return;

      }


      const sessionToken =
        localStorage.getItem(
          SESSION_TOKEN_KEY
        );


      if (!sessionToken) {

        alert(
          "Your SimpoChat session is not available. Please try again."
        );

        return;

      }


      const saveButton =
        form.querySelector(
          'button[type="submit"]'
        );


      if (saveButton) {

        saveButton.disabled =
          true;

        saveButton.textContent =
          "Saving...";

      }


      try {

        const response =
          await fetch(
            SIMPOCHAT_ACCESS_URL,
            {
              method: "POST",

              headers: {
                "Content-Type":
                  "application/json",

                "Authorization":
                  `Bearer ${sessionToken}`
              },

              body: JSON.stringify({

                action:
                  "update_profile",

                name,

                email,

                occupation,

                avatar_url:
                  pendingProfilePhoto !== null
                    ? pendingProfilePhoto
                    : undefined

              })
            }
          );


        const data =
          await response.json();


        if (
          !response.ok ||
          data.allowed !== true ||
          !data.user
        ) {

          throw new Error(
            data.message ||
            "Unable to save your profile."
          );

        }


        /*
         * Use the authoritative
         * Supabase profile.
         */

        state.currentUser.name =
          data.user.name ||
          name;


        state.currentUser.email =
          data.user.email ||
          email;


        state.currentUser.occupation =
           Array.isArray(data.user.occupation)
           ? data.user.occupation
           : data.user.occupation
           ? [data.user.occupation]
           : occupation;


        state.currentUser.avatarImage =
          data.user.avatar_url ||
          "";


        state.currentUser.avatar =
          state.currentUser.name
            .charAt(0)
            .toUpperCase();


        saveState();


        modalRoot.innerHTML =
          "";


        render();


      } catch (error) {

        console.error(
          "SimpoChat profile save failed:",
          error
        );


        alert(
          error?.message ||
          "Unable to save your profile."
        );


        if (saveButton) {

          saveButton.disabled =
            false;

          saveButton.textContent =
            "Save Profile";

        }

      }
    }
  );

  }
}



/* ---------------------------------------------------------
   ABOUT
   --------------------------------------------------------- */

function openAbout() {

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            About SimpoChat
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <div class="about-content">

          <div class="profile-avatar">
            S
          </div>

          <h2>
            SimpoChat
          </h2>

          <p>
            A group-focused communication platform
            designed around communities, conversations
            and temporary content.
          </p>

        </div>

      </div>

    </div>

  `;
}


/* ---------------------------------------------------------
   POST REACTIONS — SUPABASE CONNECTED
   --------------------------------------------------------- */

function reactToPost(postId) {
  const post = state.posts.find(
    item => String(item.id) === String(postId)
  );

  if (!post) return;

  const existing = document.getElementById(
    "simpoPostReactionsPanel"
  );

  if (existing) {
    existing.remove();
    return;
  }

  const activeVideo = modalRoot.querySelector(
    ".post-viewer video"
  );

  const wasPlaying = Boolean(
    activeVideo &&
    !activeVideo.paused &&
    !activeVideo.ended
  );

  if (wasPlaying) {
    activeVideo.pause();
  }

  const panel = document.createElement("div");

  panel.id = "simpoPostReactionsPanel";

  panel.innerHTML = `
    <div class="simpo-reactions-backdrop"></div>

    <section
      class="simpo-reactions-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Post reactions"
    >
      <header class="simpo-reactions-header">
        <h2>Reactions</h2>

        <button
          type="button"
          class="simpo-reactions-close"
          aria-label="Close reactions"
        >×</button>
      </header>

      <div class="simpo-reactions-list">
        <div class="simpo-reactions-loading">
          <span class="simpo-reactions-spinner"></span>
          <p>Loading reactions...</p>
        </div>
      </div>

      <div class="simpo-reactions-composer">
        <button
          type="button"
          class="simpo-emoji-trigger"
          aria-label="Choose an emoji reaction"
        >
          😊
          <span>Choose a reaction</span>
        </button>

        <div class="simpo-emoji-picker" hidden>
          <button type="button" data-emoji="❤️">❤️</button>
          <button type="button" data-emoji="😂">😂</button>
          <button type="button" data-emoji="😍">😍</button>
          <button type="button" data-emoji="😮">😮</button>
          <button type="button" data-emoji="😢">😢</button>
          <button type="button" data-emoji="🔥">🔥</button>
          <button type="button" data-emoji="👍">👍</button>
          <button type="button" data-emoji="👏">👏</button>
          <button type="button" data-emoji="🥰">🥰</button>
          <button type="button" data-emoji="🙏">🙏</button>
          <button type="button" data-emoji="💯">💯</button>
          <button type="button" data-emoji="🎉">🎉</button>
        </div>
      </div>
    </section>
  `;

  modalRoot.appendChild(panel);

  const list = panel.querySelector(
    ".simpo-reactions-list"
  );

  const picker = panel.querySelector(
    ".simpo-emoji-picker"
  );

  const emojiTrigger = panel.querySelector(
    ".simpo-emoji-trigger"
  );

  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  let closed = false;
  let selectedEmoji = "";

  function closePanel() {
    if (closed) return;

    closed = true;
    panel.remove();

    if (
      wasPlaying &&
      activeVideo &&
      activeVideo.isConnected
    ) {
      const result = activeVideo.play();

      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    }
  }

  panel.querySelector(
    ".simpo-reactions-close"
  ).addEventListener("click", closePanel);

  panel.querySelector(
    ".simpo-reactions-backdrop"
  ).addEventListener("click", closePanel);

  panel.querySelector(
    ".simpo-reactions-sheet"
  ).addEventListener("click", event => {
    event.stopPropagation();
  });

  emojiTrigger.addEventListener("click", () => {
    picker.hidden = !picker.hidden;
  });

  async function reactionRequest(action, extra = {}) {
    if (!sessionToken) {
      throw new Error(
        "Your session has expired. Please reopen SimpoChat."
      );
    }

    const response = await fetch(
      SIMPOCHAT_ACCESS_URL,
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken}`
        },

        body: JSON.stringify({
          action,
          post_id: String(post.id),
          ...extra
        })
      }
    );

    const result = await response.json().catch(
      () => ({})
    );

    if (!response.ok || result.allowed === false) {
      throw new Error(
        result.message || "Unable to complete this action."
      );
    }

    return result;
  }

  function showMessage(message) {
    list.replaceChildren();

    const empty = document.createElement("div");
    empty.className = "simpo-reactions-empty";

    const title = document.createElement("h3");
    title.textContent = message;

    empty.appendChild(title);
    list.appendChild(empty);
  }

  function renderReactions(reactions) {
    if (!reactions.length) {
      list.innerHTML = `
        <div class="simpo-reactions-empty">
          <div class="simpo-reactions-empty-icon">♡</div>
          <h3>No reactions yet</h3>
          <p>Be the first to react to this post.</p>
        </div>
      `;

      return;
    }

    list.replaceChildren();

    reactions.forEach(reaction => {
      const row = document.createElement("div");

      row.className = "simpo-reaction-row";

      const avatar = document.createElement("div");

      avatar.className = "simpo-reaction-avatar";

      const name = String(
        reaction.userName || "Member"
      );

      avatar.textContent =
        name.trim().charAt(0).toUpperCase() || "?";

      if (reaction.userAvatarUrl) {
        const img = document.createElement("img");

        img.src = reaction.userAvatarUrl;
        img.alt = "";
        img.loading = "lazy";

        img.onerror = () => {
          img.remove();
        };

        avatar.replaceChildren(img);
      }

      const userName = document.createElement("div");

      userName.className = "simpo-reaction-user";
      userName.textContent = name;

      const emoji = document.createElement("span");

      emoji.className = "simpo-reaction-emoji";
      emoji.textContent = reaction.emoji;

      row.append(avatar, userName, emoji);

      list.appendChild(row);
    });
  }

  async function loadReactions() {
    list.innerHTML = `
      <div class="simpo-reactions-loading">
        <span class="simpo-reactions-spinner"></span>
        <p>Loading reactions...</p>
      </div>
    `;

    try {
      const result = await reactionRequest(
        "list_post_reactions"
      );

      if (closed) return;

      const reactions = Array.isArray(result.reactions)
        ? result.reactions
        : [];

      const mine = reactions.find(
        reaction =>
          reaction.userId &&
          reaction.emoji &&
          reaction.userId === result.currentUserId
      );

      if (mine) {
        selectedEmoji = mine.emoji;
      }

      renderReactions(reactions);
    } catch (error) {
      if (closed) return;

      showMessage(
        error.message || "Unable to load reactions."
      );
    }
  }

  async function saveReaction(emoji) {
    picker.hidden = true;

    selectedEmoji = emoji;

    emojiTrigger.innerHTML = "";

    const selected = document.createElement("span");

    selected.textContent = emoji;
    selected.style.fontSize = "27px";

    const label = document.createElement("span");

    label.textContent = "Saving reaction...";

    emojiTrigger.append(selected, label);

    try {
      await reactionRequest(
        "set_post_reaction",
        { emoji }
      );

      if (closed) return;

      label.textContent = "Change reaction";

      await loadReactions();
    } catch (error) {
      if (closed) return;

      label.textContent = "Choose a reaction";

      alert(
        error.message || "Unable to save your reaction."
      );
    }
  }

  picker.querySelectorAll(
    "[data-emoji]"
  ).forEach(button => {
    button.addEventListener("click", () => {
      saveReaction(button.dataset.emoji);
    });
  });

  loadReactions();
}


/* ---------------------------------------------------------
   POST COMMENTS — SUPABASE CONNECTED
   --------------------------------------------------------- */

function openPostComments(postId) {
  const post = state.posts.find(
    item => String(item.id) === String(postId)
  );

  if (!post) return;

  const existing = document.getElementById(
    "simpoPostCommentsPanel"
  );

  if (existing) {
    existing.remove();
    return;
  }

  // Pause video while comments are open.
  const activeVideo = modalRoot.querySelector(
    ".post-viewer video"
  );

  const wasPlaying = Boolean(
    activeVideo &&
    !activeVideo.paused &&
    !activeVideo.ended
  );

  if (wasPlaying) {
    activeVideo.pause();
  }

  const panel = document.createElement("div");

  panel.id = "simpoPostCommentsPanel";
  panel.className = "simpo-comments-overlay";

  panel.innerHTML = `
    <div class="simpo-comments-backdrop"></div>

    <section
      class="simpo-comments-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Post comments"
    >
      <header class="simpo-comments-header">
        <h2>
          Comments
          <span class="simpo-comments-count"></span>
        </h2>

        <button
          type="button"
          class="simpo-comments-close"
          aria-label="Close comments"
        >×</button>
      </header>

      <div class="simpo-comments-list">
        <div class="simpo-comments-loading">
          <span class="simpo-reactions-spinner"></span>
          <p>Loading comments...</p>
        </div>
      </div>

      <form
        class="message-composer simpo-comments-composer"
        id="simpoPostCommentForm"
      >
        <input
          id="simpoPostCommentInput"
          type="text"
          maxlength="2000"
          placeholder="Add a comment..."
          autocomplete="off"
          aria-label="Write a comment"
        >

        <button
          class="send-btn"
          type="submit"
          aria-label="Send comment"
        >➤</button>
      </form>
    </section>
  `;

  modalRoot.appendChild(panel);

  const list = panel.querySelector(
    ".simpo-comments-list"
  );

  const form = panel.querySelector(
    "#simpoPostCommentForm"
  );

  const input = panel.querySelector(
    "#simpoPostCommentInput"
  );

  const count = panel.querySelector(
    ".simpo-comments-count"
  );

  let closed = false;
  let sending = false;

  const sessionToken = localStorage.getItem(
    SESSION_TOKEN_KEY
  );

  function closeComments() {
    if (closed) return;

    closed = true;
    panel.remove();

    // Resume only if the video was previously playing.
    if (
      wasPlaying &&
      activeVideo &&
      activeVideo.isConnected
    ) {
      const playPromise = activeVideo.play();

      if (
        playPromise &&
        typeof playPromise.catch === "function"
      ) {
        playPromise.catch(() => {});
      }
    }
  }

  panel.querySelector(
    ".simpo-comments-close"
  ).addEventListener("click", closeComments);

  panel.querySelector(
    ".simpo-comments-backdrop"
  ).addEventListener("click", closeComments);

  panel.querySelector(
    ".simpo-comments-sheet"
  ).addEventListener("click", event => {
    event.stopPropagation();
  });

  async function commentRequest(action, extra = {}) {
    if (!sessionToken) {
      throw new Error(
        "Your SimpoChat session is unavailable. Please reopen the app."
      );
    }

    const response = await fetch(
      SIMPOCHAT_ACCESS_URL,
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken}`
        },

        body: JSON.stringify({
          action,
          post_id: String(post.id),
          ...extra
        })
      }
    );

    const result = await response.json().catch(
      () => ({})
    );

    if (
      !response.ok ||
      result.allowed === false
    ) {
      throw new Error(
        result.message ||
        "Unable to complete the comment request."
      );
    }

    return result;
  }

  function showCommentMessage(message) {
    list.replaceChildren();

    const wrapper = document.createElement("div");

    wrapper.className = "simpo-comments-empty";

    const title = document.createElement("h3");

    title.textContent = message;

    wrapper.appendChild(title);
    list.appendChild(wrapper);
  }

  let commentsCache = [];
  function renderComments(comments) {
     if (!comments.length) {
        list.innerHTML = `
        <div class="empty">
        <div class="empty-icon">◌</div>
        <h3>Post comments</h3>
        </div>
        `;

        return;
     }

    list.replaceChildren();

    comments.forEach(comment => {
      const row = document.createElement("article");

      row.className = "simpo-comment-row";

      const avatar = document.createElement("div");

      avatar.className = "simpo-comment-avatar";

      const authorName = String(
        comment.authorName || "Member"
      );

      avatar.textContent =
        authorName.trim().charAt(0).toUpperCase() || "?";

      if (comment.authorAvatarUrl) {
        const image = document.createElement("img");

        image.src = comment.authorAvatarUrl;
        image.alt = "";
        image.loading = "lazy";

        image.onerror = () => {
          image.remove();
          avatar.textContent =
            authorName.trim().charAt(0).toUpperCase() || "?";
        };

        avatar.replaceChildren(image);
      }

      const content = document.createElement("div");

      content.className = "simpo-comment-content";

      const author = document.createElement("div");

      author.className = "simpo-comment-author";
      author.textContent = authorName;

      const body = document.createElement("div");

      body.className = "simpo-comment-body";
      body.textContent = comment.body || "";

content.append(author, body);

const likeControl = document.createElement("div");
likeControl.className = "simpo-comment-like-control";

const likeButton = document.createElement("button");
likeButton.type = "button";
likeButton.className = "simpo-comment-like-btn";
likeButton.dataset.commentLike = comment.id;
likeButton.setAttribute("aria-label", comment.likedByMe ? "Unlike comment" : "Like comment");
likeButton.setAttribute("aria-pressed", String(Boolean(comment.likedByMe)));
likeButton.title = comment.likedByMe ? "Unlike" : "Like";
likeButton.disabled = Boolean(comment.pending);

likeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h4V9H1v12zM23 10c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/></svg>';

if (comment.likedByMe) {
  likeButton.classList.add("is-liked");
}

const likeCount = document.createElement("span");
likeCount.className = "simpo-comment-like-count";
likeCount.textContent = String(Number(comment.likeCount || 0));

likeControl.append(likeButton, likeCount);
row.append(avatar, content, likeControl);

list.appendChild(row);
    });
  }
   
const pendingCommentLikes = new Set();

list.addEventListener("click", async event => {
  const button = event.target.closest("[data-comment-like]");

  if (!button || !list.contains(button)) return;

  const commentId = button.dataset.commentLike;

  const comment = commentsCache.find(
    item => item.id === commentId
  );

  if (
    !comment ||
    comment.pending ||
    pendingCommentLikes.has(commentId)
  ) return;

  const nextLiked = !Boolean(comment.likedByMe);

  pendingCommentLikes.add(commentId);
  button.disabled = true;

  try {
    const result = await commentRequest(
      "set_post_comment_like",
      {
        comment_id: commentId,
        liked: nextLiked
      }
    );

    comment.likedByMe = Boolean(result.liked);
    comment.likeCount = Number(result.likeCount || 0);

    renderComments(commentsCache);

  } catch (error) {
    alert(error.message || "Unable to update this like.");

  } finally {
    pendingCommentLikes.delete(commentId);

    if (button.isConnected) {
      button.disabled = false;
    }
  }
});
   
  async function loadComments() {
    list.innerHTML = `
      <div class="simpo-comments-loading">
        <span class="simpo-reactions-spinner"></span>
        <p>Loading comments...</p>
      </div>
    `;

    try {
      const result = await commentRequest(
        "list_post_comments"
      );

      if (closed) return;

      const comments = Array.isArray(result.comments)
        ? result.comments
        : [];

      commentsCache = [...comments];

      count.textContent = `(${comments.length})`;

      renderComments(comments);

      // Keep the newest comments visible.
      list.scrollTop = list.scrollHeight;

    } catch (error) {
      if (closed) return;

      showCommentMessage(
        error.message || "Unable to load comments."
      );
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (sending || closed) return;

    const commentText = input.value.trim();

    if (!commentText) {
      input.focus();
      return;
    }

    if (commentText.length > 2000) {
      alert("Your comment is too long.");
      return;
    }

    sending = true;

    const sendButton = form.querySelector(
      'button[type="submit"]'
    );

    if (sendButton) sendButton.disabled = true;

    const optimisticId = `pending-${Date.now()}`;

    const optimisticComment = {
      id: optimisticId,
      authorName: state.currentUser?.name || "You",
      authorAvatarUrl: state.currentUser?.avatarImage || "",
      body: commentText,
      createdAt: new Date().toISOString(),
      pending: true
    };

    commentsCache.push(optimisticComment);
    input.value = "";
    renderComments(commentsCache);
    list.scrollTop = list.scrollHeight;

    try {
      const result = await commentRequest(
        "add_post_comment",
        { comment: commentText }
      );

      if (closed) return;

      if (!result.comment) {
        throw new Error(
          "The server did not return the saved comment."
        );
      }

      const pendingIndex = commentsCache.findIndex(
        comment => comment.id === optimisticId
      );

      if (pendingIndex >= 0) {
        commentsCache[pendingIndex] = result.comment;
      } else {
        commentsCache.push(result.comment);
      }

      post.comments = Number(post.comments || 0) + 1;
      count.textContent = `(${commentsCache.length})`;

      saveState();
      renderComments(commentsCache);
      list.scrollTop = list.scrollHeight;

    } catch (error) {
      if (closed) return;

      commentsCache = commentsCache.filter(
        comment => comment.id !== optimisticId
      );

      input.value = commentText;
      renderComments(commentsCache);

      alert(
        error.message || "Unable to send your comment."
      );

    } finally {
      sending = false;

      if (sendButton?.isConnected) {
        sendButton.disabled = false;
      }
    }
  });

  loadComments();
}


/* ---------------------------------------------------------
   OFFICIAL / BUSINESS GROUP MESSAGE REACTIONS
   --------------------------------------------------------- */

async function openMessageReactions(messageId) {
  const token = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!token) {
    alert("Please reopen SimpoChat and try again.");
    return;
  }

  const emojis = ["❤️", "😂", "😍", "😮", "😢", "🔥", "👍", "👏", "🙏", "🎉"];

  const host = document.createElement("div");
  host.className = "simpo-message-reaction-picker";

  host.innerHTML = `
    <div class="simpo-reaction-backdrop"></div>
    <section class="simpo-reaction-sheet">
      <header>
        <strong>React to message</strong>
        <button type="button" class="simpo-reaction-close">×</button>
      </header>

      <div class="simpo-reaction-grid">
        ${emojis.map(emoji =>
          `<button type="button" data-emoji="${emoji}">${emoji}</button>`
        ).join("")}
      </div>

      <button type="button" class="simpo-reaction-remove">
        Remove my reaction
      </button>
    </section>
  `;

  document.body.appendChild(host);

  const close = () => host.remove();

  host.querySelector(".simpo-reaction-backdrop")
    .addEventListener("click", close);

  host.querySelector(".simpo-reaction-close")
    .addEventListener("click", close);

  async function request(action, extra = {}) {
    const response = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        action,
        message_id: String(messageId),
        ...extra
      })
    });

    const result = await response.json();

    if (!response.ok || result.allowed === false) {
      throw new Error(result.message || "Reaction request failed.");
    }

    return result;
  }

  function renderReactions(result) {
    const selector =
      `.announcement-message-actions[data-interaction-message="${CSS.escape(String(messageId))}"]`;

    const bar = document.querySelector(selector);
    if (!bar) return;

    let summary = bar.previousElementSibling;

    if (!summary?.classList.contains("announcement-reaction-summary")) {
      summary = document.createElement("div");
      summary.className = "announcement-reaction-summary";
      bar.before(summary);
    }

    summary.replaceChildren();

    const groups = new Map();

    (result.reactions || []).forEach(item => {
      const current = groups.get(item.emoji) || {
        count: 0,
        mine: false
      };

      current.count++;

      if (item.userId === result.currentUserId) {
        current.mine = true;
      }

      groups.set(item.emoji, current);
    });

    groups.forEach((data, emoji) => {
      const chip = document.createElement("span");

      chip.className =
        "announcement-reaction-chip" +
        (data.mine ? " is-mine" : "");

      chip.textContent = `${emoji} ${data.count}`;

      summary.appendChild(chip);
    });

    if (!summary.childElementCount) summary.remove();
  }

  try {
    const result = await request("list_message_reactions");

    renderReactions(result);

    const mine = (result.reactions || []).find(
      item => item.userId === result.currentUserId
    );

    if (mine) {
      const selected = host.querySelector(
        `[data-emoji="${CSS.escape(mine.emoji)}"]`
      );

      if (selected) selected.classList.add("is-selected");
    }

  } catch (error) {
    close();
    alert(error.message);
    return;
  }

  host.querySelectorAll("[data-emoji]").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;

      try {
        await request("set_message_reaction", {
          emoji: button.dataset.emoji
        });

        const result = await request("list_message_reactions");

        renderReactions(result);
        close();

      } catch (error) {
        alert(error.message);
        button.disabled = false;
      }
    });
  });

  host.querySelector(".simpo-reaction-remove")
    .addEventListener("click", async event => {
      event.currentTarget.disabled = true;

      try {
        await request("remove_message_reaction");

        const result = await request("list_message_reactions");

        renderReactions(result);
        close();

      } catch (error) {
        alert(error.message);
        event.currentTarget.disabled = false;
      }
    });
}


/* ---------------------------------------------------------
   OFFICIAL / BUSINESS GROUP MESSAGE COMMENTS
   --------------------------------------------------------- */

async function openMessageComments(messageId) {
  const token = localStorage.getItem(SESSION_TOKEN_KEY);

  if (!token) {
    alert("Please reopen SimpoChat and try again.");
    return;
  }

  const panel = document.createElement("div");
  panel.className = "simpo-message-comments-panel";

  panel.innerHTML = `
    <div class="simpo-comments-backdrop"></div>

    <section class="simpo-comments-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Message comments">

      <header class="simpo-comments-header">
        <div>
          <h2>Comments</h2>
          <span class="simpo-comments-count">Loading...</span>
        </div>
        <button type="button"
          class="simpo-comments-close">×</button>
      </header>

      <div class="simpo-comments-list">
        <p>Loading comments...</p>
      </div>

      <form class="simpo-comments-composer">
        <input
          type="text"
          maxlength="2000"
          placeholder="Write a comment..."
          autocomplete="off"
          required
        >
        <button type="submit" class="send-btn">➤</button>
      </form>

    </section>
  `;

  (typeof modalRoot !== "undefined" && modalRoot
    ? modalRoot
    : document.body).appendChild(panel);

  const list = panel.querySelector(".simpo-comments-list");
  const form = panel.querySelector(".simpo-comments-composer");
  const input = form.querySelector("input");
  const sendButton = form.querySelector("button");
  const countLabel = panel.querySelector(".simpo-comments-count");

  function close() {
    panel.remove();
  }

  panel.querySelector(".simpo-comments-close")
    .addEventListener("click", close);

  panel.querySelector(".simpo-comments-backdrop")
    .addEventListener("click", close);

  panel.querySelector(".simpo-comments-sheet")
    .addEventListener("click", event => event.stopPropagation());

  async function request(action, extra = {}) {
    const response = await fetch(SIMPOCHAT_ACCESS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        action,
        message_id: String(messageId),
        ...extra
      })
    });

    const result = await response.json();

    if (!response.ok || result.allowed === false) {
      throw new Error(result.message || "Comment request failed.");
    }

    return result;
  }

  function updateCommentCount(count) {
    countLabel.textContent =
      count === 1 ? "1 comment" : `${count} comments`;

    const selector =
      `.announcement-message-actions[data-interaction-message="${CSS.escape(String(messageId))}"]`;

    const actionBar = document.querySelector(selector);
    const commentButton =
      actionBar?.querySelector(".announcement-comment-btn");

    if (commentButton) {
      commentButton.replaceChildren();

      const icon = document.createElement("span");
      icon.textContent = "▢";

      commentButton.append(
        icon,
        document.createTextNode(
          count ? `Comments · ${count}` : "Comments"
        )
      );
    }
  }

  function render(comments) {
    list.replaceChildren();

    if (!comments.length) {
      const empty = document.createElement("div");
      empty.className = "simpo-comments-empty";

      const heading = document.createElement("h3");
      heading.textContent = "No comments yet";

      const message = document.createElement("p");
      message.textContent =
        "Be the first to join the conversation.";

      empty.append(heading, message);
      list.appendChild(empty);
      return;
    }

    comments.forEach(comment => {
      const row = document.createElement("article");
      row.className = "simpo-comment-row";

      const avatar = document.createElement("div");
      avatar.className = "simpo-comment-avatar";

      if (comment.authorAvatarUrl) {
        const image = document.createElement("img");
        image.src = comment.authorAvatarUrl;
        image.alt = "";
        image.loading = "lazy";
        avatar.appendChild(image);
      } else {
        avatar.textContent =
          (comment.authorName || "M")
            .trim().charAt(0).toUpperCase();
      }

      const content = document.createElement("div");
      content.className = "simpo-comment-content";

      const meta = document.createElement("div");
      meta.className = "simpo-comment-meta";

      const author = document.createElement("strong");
      author.className = "simpo-comment-author";
      author.textContent = comment.authorName || "Member";

      const time = document.createElement("time");

      if (comment.createdAt) {
        const date = new Date(comment.createdAt);

        if (!Number.isNaN(date.getTime())) {
          time.dateTime = date.toISOString();
          time.textContent = date.toLocaleString();
        }
      }

      const body = document.createElement("p");
      body.className = "simpo-comment-body";
      body.textContent = comment.body || "";

      meta.append(author, time);
content.append(meta, body);

const likeControl = document.createElement("div");
likeControl.className = "simpo-comment-like-control";

const likeButton = document.createElement("button");
likeButton.type = "button";
likeButton.className = "simpo-comment-like-btn";
likeButton.dataset.commentLike = comment.id;
likeButton.setAttribute("aria-label", comment.likedByMe ? "Unlike comment" : "Like comment");
likeButton.setAttribute("aria-pressed", String(Boolean(comment.likedByMe)));
likeButton.title = comment.likedByMe ? "Unlike" : "Like";

likeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h4V9H1v12zM23 10c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/></svg>';

if (comment.likedByMe) {
  likeButton.classList.add("is-liked");
}

const likeCount = document.createElement("span");
likeCount.className = "simpo-comment-like-count";
likeCount.textContent = String(Number(comment.likeCount || 0));

likeControl.append(likeButton, likeCount);
row.append(avatar, content, likeControl);

list.appendChild(row);
    });
  }
   
let messageCommentsCache = [];

const pendingMessageCommentLikes = new Set();

list.addEventListener("click", async event => {
  const button = event.target.closest("[data-comment-like]");

  if (!button || !list.contains(button)) return;

  const commentId = button.dataset.commentLike;

  const comment = messageCommentsCache.find(
    item => item.id === commentId
  );

  if (
    !comment ||
    pendingMessageCommentLikes.has(commentId)
  ) return;

  const nextLiked = !Boolean(comment.likedByMe);

  pendingMessageCommentLikes.add(commentId);
  button.disabled = true;

  try {
    const result = await request(
      "set_message_comment_like",
      {
        comment_id: commentId,
        liked: nextLiked
      }
    );

    comment.likedByMe = Boolean(result.liked);
    comment.likeCount = Number(result.likeCount || 0);

    render(messageCommentsCache);

  } catch (error) {
    alert(error.message || "Unable to update this like.");

  } finally {
    pendingMessageCommentLikes.delete(commentId);

    if (button.isConnected) {
      button.disabled = false;
    }
  }
});
   
  async function load() {
    try {
      const result = await request("list_message_comments");

      if (!panel.isConnected) return;

      const comments = result.comments || [];
       
       messageCommentsCache = [...comments];

      render(messageCommentsCache);
      updateCommentCount(comments.length);

    } catch (error) {
      if (panel.isConnected) {
        list.textContent = error.message;
        countLabel.textContent = "Comments unavailable";
      }
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();

    const comment = input.value.trim();

    if (!comment) return;

    sendButton.disabled = true;
    input.disabled = true;

    try {
      await request("add_message_comment", { comment });

      input.value = "";
      await load();
      input.focus();

    } catch (error) {
      alert(error.message);

    } finally {
      sendButton.disabled = false;
      input.disabled = false;
    }
  });

  load();
}


/* =========================================================
   SIMPOCHAT — SECTION 5/5
   EVENTS + NAVIGATION + ACTIONS + CLEANUP + STARTUP
   ========================================================= */


/* ---------------------------------------------------------
   GLOBAL CLICK HANDLER
   --------------------------------------------------------- */

document.addEventListener(
  "click",
  event => {

    const target =
      event.target.closest(
        
"[data-action], [data-close], [data-group-action], [data-post-id], [data-post-reaction], [data-post-comments], [data-member-id], [data-temp-invite], [data-temp-chat-id], [data-message-interaction]"

      );


    if (!target) {
      return;
    }


    
   /* -------------------------------------
   CLOSE MODALS / POST VIEWER
   ------------------------------------- */

const clickedElement =
  event.target;

const clickedModal =
  clickedElement.closest(
    ".modal"
  );

const clickedPostViewer =
  clickedElement.closest(
    ".post-viewer"
  );

const clickedModalBackdrop =
  clickedElement.closest(
    ".modal-backdrop"
  );

const clickedPostViewerBackdrop =
  clickedElement.closest(
    ".post-viewer-backdrop"
  );


/*
 * REAL CLOSE BUTTONS
 *
 * IMPORTANT:
 *
 * Do NOT search for [data-close]
 * globally because the backdrop
 * itself also has data-close.
 *
 * Only elements INSIDE the modal
 * or post viewer can act as a
 * close button.
 */

const closeControl =
  clickedElement.closest(
    ".modal [data-close], .post-viewer [data-close]"
  );


/*
 * CLOSE BUTTON / CANCEL
 */

if (
  closeControl &&
  (
    clickedModal ||
    clickedPostViewer
  )
) {

  modalRoot.innerHTML = "";

  return;

}


/*
 * CLICK DIRECTLY ON MODAL BACKDROP
 *
 * Clicking inside the modal must
 * NOT close it.
 */

if (
  clickedModalBackdrop &&
  !clickedModal &&
  clickedElement ===
    clickedModalBackdrop
) {

  modalRoot.innerHTML = "";

  return;

}


/*
 * CLICK DIRECTLY ON POST VIEWER
 * BACKDROP
 */

if (
  clickedPostViewerBackdrop &&
  !clickedPostViewer &&
  clickedElement ===
    clickedPostViewerBackdrop
) {

  modalRoot.innerHTML = "";

  return;

}

    /* -------------------------------------
       GROUP ACTION MENU
       ------------------------------------- */

    if (
      target.dataset.groupAction
    ) {

      const action =
        target.dataset.groupAction;

      const id =
        target.dataset.groupId;


      modalRoot.innerHTML = "";


      if (action === "star") {

        toggleStarred(id);

        return;
      }


      if (action === "archive") {

        toggleArchived(id);

        return;
      }


      if (action === "select") {

        enterSelectionMode(id);

        return;
      }


      if (action === "open") {

        openGroup(id);

        return;
      }

    }


    /* -------------------------------------
       POST CARD
       ------------------------------------- */

    if (
      target.dataset.postId
    ) {

      openPost(
        target.dataset.postId
      );

      return;
    }


    /* -------------------------------------
       POST REACTION
       ------------------------------------- */

    if (
      target.dataset.postReaction
    ) {

      reactToPost(
        target.dataset.postReaction
      );

      return;
    }


    /* -------------------------------------
       POST COMMENTS
       ------------------------------------- */

    if (
      target.dataset.postComments
    ) {

      openPostComments(
        target.dataset.postComments
      );

      return;
    }


    /* -------------------------------------
       OFFICIAL / BUSINESS MESSAGE INTERACTIONS
       ------------------------------------- */

    if (target.dataset.messageInteraction) {

      const messageId = target.dataset.messageId;

      if (!messageId) return;

      if (target.dataset.messageInteraction === "react") {
        openMessageReactions(messageId);
        return;
      }

      if (target.dataset.messageInteraction === "comment") {
        openMessageComments(messageId);
        return;
      }

    }


    /* -------------------------------------
       TEMPORARY CHAT INVITE
       ------------------------------------- */

    if (
      target.dataset.tempInvite
    ) {

      sendTemporaryChatInvite(
         target.dataset.tempInvite,
         state.selectedGroup
      );

      return;
    }


         /* -------------------------------------
       EXISTING TEMPORARY CHAT
       ------------------------------------- */

if (
  target.dataset.tempChatId
) {

  // Save the inbox before opening the conversation.
  trackSimpoChatScreenNavigation();

state.selectedTemporaryChatId =
  target.dataset.tempChatId;

// Start every opening at the newest four messages.
temporaryChatVisibleCounts.set(
  state.selectedTemporaryChatId,
  4
);

state.screen =
  "temporary-chat";

  saveState();

  render();

  return;
}

     
    /* -------------------------------------
       MEMBER
       ------------------------------------- */

if (
  target.dataset.memberId
) {
  // Never open a temporary invitation to yourself.
  if (
    target.dataset.memberId === state.currentUser?.id
  ) {
    return;
  }

  startTemporaryChat(
    target.dataset.memberId
  );

  return;
}


    /* -------------------------------------
       NORMAL ACTIONS
       ------------------------------------- */

    const action =
      target.dataset.action;


    if (!action) {
      return;
    }


    handleAction(
       action,
       target
    );

  }
);


/* ---------------------------------------------------------
   ACTION ROUTER
   --------------------------------------------------------- */

async function handleAction(
   action,
   actionTarget
) {

  switch (action) {


    /* ================================
       NAVIGATION
       ================================= */

    case "home":

      if (state.screen === "group-chat" && state.selectedGroup) {
        await markGroupAsRead(state.selectedGroup);
      }
        
      state.screen =
        "home";

      state.selectionMode =
        false;

      state.selectedItems =
        [];

      saveState();

      render();

      break;


    case "starred":

  /* Close the main menu before opening Starred. */
  if (typeof modalRoot !== "undefined") {
    modalRoot.innerHTML = "";
  }

  state.screen =
    "starred";

  state.selectionMode =
    false;

  state.selectedItems =
    [];

  saveState();

  render();

  break;


    case "archived":

  /* Close the main menu before opening Archived. */
  if (typeof modalRoot !== "undefined") {
    modalRoot.innerHTML = "";
  }

  state.screen =
    "archived";

  state.selectionMode =
    false;

  state.selectedItems =
    [];

  saveState();

  render();

  break;

        
    case "group-read-filter":

      state.groupReadFilter =
        actionTarget.dataset.filter || "all";

      saveState();

      render();

      break;

        
case "accept-temporary-invite":

  await acceptTemporaryChatInvite(
    actionTarget.dataset.inviteId
  );

  break;


case "reject-temporary-invite":

  await rejectTemporaryChatInvite(
    actionTarget.dataset.inviteId
  );

  break;
        

case "finish-temp-chat":

  await finishTemporaryChat();

  break;


case "mute-temporary-inviter":

  await muteTemporaryInviter(
    actionTarget.dataset.userId
  );

  break;


case "temporary-chat-messages":

    state.temporaryChatTab = "messages";

    // Save the selected inbox tab in navigation history.
    trackSimpoChatScreenNavigation();

    scrollTemporaryChatTo("messages");

    break;


case "temporary-chat-invites":

    state.temporaryChatTab = "invites";

    // Save the selected inbox tab in navigation history.
    trackSimpoChatScreenNavigation();

    scrollTemporaryChatTo("invites");

    break;
      

       /* ================================
       HOME HEADER / FLOATING BUTTONS
       ================================= */

case "open-temporary-chat":

  // Record the page the user is leaving.
  trackSimpoChatScreenNavigation();

  state.selectedTemporaryChatId = null;

  state.screen = "temporary-chat-inbox";

  state.temporaryChatTab = "messages";

  saveState();

  render();

  break;
        
        
     case "open-posts":

      state.postFilter =
        "all";

      state.screen =
        "posts";

      saveState();

      render();

      break;



     case "open-search":
        
        if (
           String(state.screen || "").startsWith("admin-")
        ) {
           state.adminSearchQuery = "";
           state.screen = "admin-search";
        } else {
           state.screen = "search";
        }
        
        saveState();
        render();
        
        break;



    case "open-menu":

      openMainMenu();

      break;


    case "join-group":

  /*
   * The floating + button has two functions:
   *
   * HOME  → search/join an existing group
   * POSTS → create a new post
   *
   * The visible + symbol does not change.
   */

  if (
    state.screen ===
    "posts"
  ) {

    openCreatePost();

  } else {

    state.screen =
      "search";

    state.searchQuery =
      "";

    saveState();

    render();

  }

  break;


    case "posts":

      state.screen =
        "posts";

      saveState();

      render();

      break;


    case "search":
        
        break;
     
     
     case "admin-login":
        
        if (typeof modalRoot !== "undefined") {
           modalRoot.innerHTML = "";
        }
        
        await requestSimpoAdminMagicLink();
        
        break;


    case "admin-dashboard":

      state.screen = "admin-dashboard";
      state.adminReportFilter = "all";

      if (typeof modalRoot !== "undefined") {
        modalRoot.innerHTML = "";
      }

      saveState();
      render();

      break;


    case "admin-create-official-group": {

      try {

        const access = await callSimpoAdmin(
          "admin_status"
        );

        if (!access.can_create_official_groups) {
          alert("You do not have permission to create official groups.");
          break;
        }

      const name = await simpoPrompt(
         "Enter the official group name:"
      );

        if (!name || !name.trim()) {
          break;
        }

        const categoryText = await simpoPrompt(
           "Enter the official group category:"
        );

        if (!categoryText || !categoryText.trim()) {
          break;
        }

        alert("Choose the Official Group profile photo.");

        const photoDataUrl = await chooseGroupProfilePhoto();

        if (!photoDataUrl) {
          alert("A group photo is required. The group was not created.");
          break;
        }

        const result = await callSimpoAdmin(
          "admin_create_official_group",
          {
            name: name.trim(),
            category: [categoryText.trim()],
            icon: "",
            photo_data_url: photoDataUrl
          }
        );

        if (!result.group || !result.group.photo_url) {
          throw new Error("The Official Group or its profile photo was not saved.");
        }

        alert("Official Group created successfully.");

        state.screen = "admin-groups";
        saveState();
        render();

      } catch (error) {

        console.error(
          "Official group creation failed:",
          error
        );

        alert(
          error.message || "Unable to create official group."
        );

      }

      break;
    }


case "admin-create-verified-business-group": {

  try {

    const access = await callSimpoAdmin(
      "admin_status"
    );

    if (!access.can_create_verified_business_accounts) {
      alert("You do not have permission to create Verified Business Groups.");
      break;
    }

    // 1. GROUP NAME
    const name = await simpoPrompt(
       "Enter the Verified Business Group name (no spaces):"
    );
    if (!name || !name.trim()) {
      break;
    }

    // 2. CATEGORY
    const categoryText = await simpoPrompt(
       "Enter the group categories separated by commas:",
       "Business"
    );

    const category = categoryText
      ? [...new Set(
          categoryText
            .split(",")
            .map(item => item.trim())
            .filter(Boolean)
        )]
      : [];

    if (!category.length) {
      alert("At least one category is required.");
      break;
    }

    // 3. GROUP PHOTO
    alert("Choose the Verified Business Group profile photo.");

    const photoDataUrl = await chooseGroupProfilePhoto();

    if (!photoDataUrl) {
      alert("A group photo is required. No invitation was created.");
      break;
    }

    // 4. ORGANISATION EMAIL
    const managerEmail = await simpoPrompt(
       "Enter the organisation manager's registered SimpoChat email:"
    );

    if (
      !managerEmail ||
      !managerEmail.trim() ||
      !managerEmail.includes("@")
    ) {
      alert("A valid organisation email address is required.");
      break;
    }

    // CREATE ONE-TIME VERIFICATION INVITATION
    const result = await callSimpoAdmin(
      "admin_create_verified_business_group_invite",
      {
        name: name.trim(),
        manager_email: managerEmail.trim().toLowerCase(),
        category,
        icon: "",
        photo_data_url: photoDataUrl
      }
    );

    if (
      !result.invitation_created ||
      !result.verification_token
    ) {
      throw new Error(
        "The verification invitation could not be created."
      );
    }

    // BUILD THE ORGANISATION'S VERIFICATION LINK
    const inviteUrl = new URL(window.location.href);

    inviteUrl.search = "";
    inviteUrl.hash = "";

    inviteUrl.searchParams.set(
      "business_verify",
      result.verification_token
    );

    const verificationLink = inviteUrl.toString();

    let copied = false;

    try {
      await navigator.clipboard.writeText(
        verificationLink
      );

      copied = true;

    } catch (clipboardError) {
      console.warn(
        "Automatic link copying failed:",
        clipboardError
      );
    }

    if (copied) {

      alert(
        "Verification invitation created successfully.\n\n" +
        "The verification link has been copied.\n\n" +
        "Send it to the organisation manager. They must open it and enter the invited organisation email.\n\n" +
        "The link expires in 7 days and can only be used once.\n\n" +
        "The group will be created after successful verification."
      );

    } else {

      await simpoPrompt(
         "Copy this verification link and send it to the organisation manager. It expires in 7 days:",
         verificationLink
      );

    }

  } catch (error) {

    console.error(
      "Verified Business Group invitation failed:",
      error
    );

    alert(
      error.message ||
      "Unable to create the verification invitation."
    );

  }

  break;
}


    case "admin-open-group-action": {

      try {

        const actionType =
          actionTarget.dataset.groupAction;

        const access = await callSimpoAdmin(
          "admin_status"
        );

        const permitted =
          actionType === "official"
            ? access.can_create_official_groups
            : actionType === "business"
              ? access.can_create_verified_business_accounts
              : actionType === "delete"
                ? access.can_delete_groups
                : false;

        if (!permitted) {
          alert(
            "You do not have permission to perform this group action."
          );
          break;
        }


        let groups = [];
        let groupSearchRequest = 0;

        const actionTitle =
          actionType === "official"
            ? "Verify Official Groups"
            : actionType === "business"
              ? "Verify Business Groups"
              : "Delete Groups";

        modalRoot.innerHTML = `
          <div
            style="
              position:fixed;
              inset:0;
              z-index:99999;
              background:rgba(0,0,0,.72);
              display:flex;
              align-items:center;
              justify-content:center;
              padding:16px;
            "
          >

            <div
              style="
                width:100%;
                max-width:460px;
                max-height:85vh;
                overflow:auto;
                background:var(--panel,#fff);
                color:var(--text,#222);
                border-radius:18px;
                padding:20px;
              "
            >

              <h2>${esc(actionTitle)}</h2>

              <p>
                Search for the group you want to manage.
              </p>

              <input
                id="adminGroupActionSearch"
                type="search"
                placeholder="Type group name..."
                autocomplete="off"
                style="
                  width:100%;
                  box-sizing:border-box;
                  padding:12px;
                  border-radius:10px;
                  margin-bottom:14px;
                "
              >

              <div
                id="adminGroupActionResults"
              ></div>

              <button
                type="button"
                id="adminGroupActionClose"
                class="settings-button"
              >
                Cancel
              </button>

            </div>
          </div>
        `;

        const searchInput =
          document.getElementById(
            "adminGroupActionSearch"
          );

        const results =
          document.getElementById(
            "adminGroupActionResults"
          );

        function displayActionGroups() {

          const query =
            searchInput.value
              .trim()
              .toLowerCase();

          const matches =
            groups.filter(group =>
              String(group.name || "")
                .toLowerCase()
                .includes(query)
            );

          results.innerHTML =
            matches.length
              ? matches.slice(0, 50).map(group => {

                  const groupId =
                    String(group.id || "");

                  const groupName =
                    String(
                      group.name ||
                      "Unnamed group"
                    );

                  const status =
                    actionType === "official"
                      ? group.is_official
                        ? "Official group"
                        : "Not official"
                      : actionType === "business"
                        ? group.is_verified_business
                          ? "Verified Business"
                          : "Not verified"
                        : "Available for deletion";

                  const buttonLabel =
                    actionType === "official"
                      ? group.is_official
                        ? "Remove Official Status"
                        : "Verify as Official"
                      : actionType === "business"
                        ? group.is_verified_business
                          ? "Remove Business Verification"
                          : "Verify Business"
                        : "Select for Deletion";

                  return `
                    <div
                      style="
                        border:1px solid var(--border,#ddd);
                        border-radius:12px;
                        padding:12px;
                        margin-bottom:10px;
                      "
                    >

                      <strong>
                        ${esc(groupName)}
                      </strong>

                      <p>
                        ${esc(status)}
                      </p>

                      <button
                        type="button"
                        class="settings-button"
                        data-action-group-id="${esc(groupId)}"
                        data-action-group-name="${esc(groupName)}"
                        data-action-group-enabled="${
                          actionType === "official"
                            ? !group.is_official
                            : actionType === "business"
                              ? !group.is_verified_business
                              : ""
                        }"
                      >
                        ${esc(buttonLabel)}
                      </button>

                    </div>
                  `;

                }).join("")
             
              : query
                ? `
                    <p>
                      No group matching "${esc(query)}" was found.
                    </p>
                  `
                : `
                    <p>
                      Type a group name to search all SimpoChat groups.
                    </p>
                  `;
        }

        searchInput.addEventListener(
          "input",
          async () => {

            const search =
              searchInput.value.trim();

            const requestId =
              ++groupSearchRequest;

            if (!search) {
              groups = [];
              displayActionGroups();
              return;
            }

            results.innerHTML = `
              <p>
                Searching groups...
              </p>
            `;

            try {

              const response =
                await callSimpoAdmin(
                  "admin_list_groups",
                  {
                    search
                  }
                );

              if (
                requestId !==
                groupSearchRequest
              ) {
                return;
              }

              groups =
                safeArray(
                  response.groups
                );

              displayActionGroups();

            } catch (error) {

              if (
                requestId !==
                groupSearchRequest
              ) {
                return;
              }

              results.innerHTML = `
                <p>
                  ${esc(
                    error.message ||
                    "Unable to search groups."
                  )}
                </p>
              `;

            }

          }
        );

        results.addEventListener(
          "click",
          async event => {

            const button =
              event.target.closest(
                "[data-action-group-id]"
              );

            if (!button) {
              return;
            }

            const groupId =
              button.dataset.actionGroupId;

            const groupName =
              button.dataset.actionGroupName;

            const enabled =
              button.dataset.actionGroupEnabled;

            modalRoot.innerHTML = "";

            if (actionType === "delete") {

              await handleAction(
                "admin-delete-group",
                {
                  dataset: {
                    groupId,
                    groupName
                  }
                }
              );

              return;
            }

            await handleAction(
              "admin-update-group-verification",
              {
                dataset: {
                  groupId,
                  groupName,
                  verificationType:
                    actionType,
                  enabled
                }
              }
            );

          }
        );

        document
          .getElementById(
            "adminGroupActionClose"
          )
          .addEventListener(
            "click",
            () => {
              modalRoot.innerHTML = "";
            }
          );

        displayActionGroups();

      } catch (error) {

        console.error(
          "Group action search failed:",
          error
        );

        alert(
          error.message ||
          "Unable to open group action search."
        );

      }

      break;
    }

        
    case "admin-section": {

      const section =
        actionTarget.dataset.section;
       
      const allowedSections = [
        "dashboard",
        "users",
        "groups",
        "reports",
        "administrators",
        "activity",
        "settings"
      ];

      if (!allowedSections.includes(section)) {
        break;
      }

      /* SUPER ADMIN ONLY SETTINGS */
      if (section === "settings") {
        try {
          const access = await callSimpoAdmin(
            "admin_status"
          );

          if (
            !access.is_admin ||
            access.role !== "super_admin"
          ) {
            alert(
              "Only the super administrator can access Admin Settings."
            );

            state.screen = "admin-dashboard";
            saveState();
            render();
            break;
          }

        } catch (error) {
          alert(
            error.message ||
            "Unable to verify administrator permissions."
          );
          break;
        }
      }

      if (section === "dashboard") {

        state.screen = "admin-dashboard";

      } else if (section === "reports") {

        state.screen = "admin-reports";
        state.adminReportFilter = "all";

      } else {

        state.screen = "admin-" + section;

      }

      if (typeof modalRoot !== "undefined") {
        modalRoot.innerHTML = "";
      }

      saveState();
      render();

      break;
    }


    case "admin-update-group-verification": {

      try {

        const access = await callSimpoAdmin(
          "admin_status"
        );

        const verificationType =
          actionTarget.dataset.verificationType;

        const permission =
          verificationType === "official"
            ? access.can_create_official_groups
            : verificationType === "business"
              ? access.can_create_verified_business_accounts
              : false;

        if (!permission) {
          alert(
            "You do not have permission to change this group's verification."
          );
          break;
        }

        const groupId =
          actionTarget.dataset.groupId;

        const groupName =
          actionTarget.dataset.groupName ||
          "this group";

        const enabled =
          actionTarget.dataset.enabled === "true";

        if (!groupId) {
          throw new Error("Group ID is missing.");
        }

        const statusName =
          verificationType === "official"
            ? "Official"
            : "Verified Business";

        const actionName =
          enabled
            ? `verify "${groupName}" as ${statusName}`
            : `remove ${statusName} status from "${groupName}"`;

        const confirmed = await simpoConfirm(
          `GROUP VERIFICATION\n\n` +
          `Are you sure you want to ${actionName}?\n\n` +
          `This change will be recorded in the administrator audit log.`
        );

        if (!confirmed) {
          break;
        }

        await callSimpoAdmin(
          "admin_update_group_verification",
          {
            group_id: groupId,
            verification_type: verificationType,
            enabled: enabled
          }
        );

        alert(
          enabled
            ? `"${groupName}" has been verified as ${statusName}.`
            : `"${groupName}" no longer has ${statusName} status.`
        );

      } catch (error) {

        console.error(
          "Group verification update failed:",
          error
        );

        alert(
          error.message ||
          "Unable to update group verification."
        );

      }

      break;
    }


    case "admin-delete-group": {

      try {

        const access = await callSimpoAdmin(
          "admin_status"
        );

        if (!access.can_delete_groups) {
          alert(
            "You do not have permission to delete groups."
          );
          break;
        }

        const groupId =
          actionTarget.dataset.groupId;

        const groupName =
          actionTarget.dataset.groupName ||
          "this group";

        if (!groupId) {
          throw new Error("Group ID is missing.");
        }

        const reason = await simpoPrompt(
          `Reason for permanently deleting "${groupName}":`
        );

        if (!reason || !reason.trim()) {
          break;
        }

        if (reason.trim().length < 3) {
          alert(
            "Please enter a deletion reason of at least 3 characters."
          );
          break;
        }

        const confirmed = await simpoConfirm(
          `PERMANENT DELETION\n\n` +
          `You are about to permanently delete "${groupName}".\n\n` +
          `This will remove the group and its associated messages, memberships and other group data.\n\n` +
          `This action cannot be undone. Continue?`
        );

        if (!confirmed) {
          break;
        }

        await callSimpoAdmin(
          "admin_delete_group",
          {
            group_id: groupId,
            reason: reason.trim()
          }
        );

        alert(
          `"${groupName}" has been permanently deleted.`
        );

      } catch (error) {

        console.error(
          "Administrator group deletion failed:",
          error
        );

        alert(
          error.message ||
          "Unable to delete this group."
        );

      }

      break;
    }


    case "admin-report-filter":

      state.adminReportFilter =
        actionTarget.dataset.status || "all";

      render();

      break;


    case "admin-report-save":

      await saveSimpoAdminReport(actionTarget);

      break;
        

    case "settings":

  /* Close the main menu before opening Settings. */
  if (typeof modalRoot !== "undefined") {
    modalRoot.innerHTML = "";
  }

  state.screen =
    "settings";

  state.selectionMode =
    false;

  state.selectedItems =
    [];

  saveState();

  render();

  break;

    /* ================================
       GROUP
       ================================= */

    case "new-group":

  /*
   * Close the menu overlay before opening
   * the full New Group screen.
   *
   * Without this, the invisible menu layer
   * can remain above the page and block taps.
   */

  if (typeof modalRoot !== "undefined") {
    modalRoot.innerHTML = "";
  }

  state.screen =
    "new-group";

  saveState();

  render();

  break;


    case "group-notifications":

      if (
        state.selectedGroup
      ) {

        openGroupNotifications(
          state.selectedGroup
        );

      }

      break;


    case "review-join-request":

      if (
        state.selectedGroup &&
        actionTarget
      ) {

        const requestId =
          actionTarget.dataset
            .requestId;

        const decision =
          actionTarget.dataset
            .requestDecision;

        const result =
          await reviewGroupJoinRequest(
            state.selectedGroup,
            requestId,
            decision
          );

        if (!result.success) {

          alert(
            result.message
          );

          break;

        }

        const group =
          getGroup(
            state.selectedGroup
          );

        const requests =
          getGroupJoinNotifications(
            state.selectedGroup
          );

        const request =
          requests.find(
            item =>
              String(item.id) ===
              String(requestId)
          );

        if (
          decision === "approved" &&
          request &&
          group
        ) {

          const alreadyMember =
            safeArray(
              group.members
            ).some(
              member =>
                String(member.id) ===
                String(request.user_id)
            );

          if (!alreadyMember) {

            group.members.push({

              id:
                request.user_id,

              name:
                request.name ||
                "SimpoChat user",

              avatar:
                request.avatar ||
                request.name
                  ?.charAt(0)
                  ?.toUpperCase() ||
                "?",

              hue:
                randomHue(),

              role:
                "member"

            });

          }

        }

        saveState();

        await openGroupNotifications(
          state.selectedGroup
        );

        renderGroupProfile();

      }

      break;


    case "group-chat":

      if (
        state.selectedGroup
      ) {

        state.screen =
          "group-chat";

        saveState();

        render();

      }

      break;


    case "group-admin-menu":

      openGroupAdminMenu();

      break;


    case "edit-group":

      openEditGroupModal();

      break;


    case "manage-group-admins":

      await openGroupPeopleManager("admins");

      break;


    case "manage-group-members":

      await openGroupPeopleManager("members");

      break;


    case "group-admin-role":

      await handleGroupAdminRoleChange(actionTarget);

      break;


    case "group-member-remove":

      await handleGroupMemberRemoval(actionTarget);

      break;

        
case "group-profile":

    if (state.selectedGroup) {

        // Close the three-dot menu first.
        if (
            typeof modalRoot !== "undefined"
        ) {
            modalRoot.innerHTML = "";
        }

        // Navigate through the central
        // screen navigation function.
        setScreen("group-profile");

    }

    break;


case "back":

  // Close a modal directly without changing screens.
  if (
    typeof modalRoot !== "undefined" &&
    modalRoot.innerHTML.trim()
  ) {

    goBack();

  } else if (
    Array.isArray(
      window.simpoChatNavigationStack
    ) &&
    window.simpoChatNavigationStack.length > 1
  ) {

    // Let the browser Back event restore the previous screen.
    window.history.back();

  } else {

    goBack();

  }

  break;


    /* ================================
       GROUP ACTIONS
       ================================= */

    case "star-group":

      if (
        state.selectedGroup
      ) {

        toggleStarred(
          state.selectedGroup
        );

      }

      break;

        
    case "share-group":

      await copyGroupInviteLink();

      break;
        

    case "leave-group":

      leaveCurrentGroup();

      break;


    /* ================================
       CHAT
       ================================= */

    case "chat-menu":

      openChatMenu();

      break;


    case "voice-call":

      startGroupCall(
        "voice"
      );

      break;


    case "video-call":

      startGroupCall(
        "video"
      );

      break;


    case "temporary-voice-call":

      startTemporaryChatCall("voice");

      break;


    case "temporary-video-call":

      startTemporaryChatCall("video");

      break;

     
     case "voice-message":

        if (state.screen === "temporary-chat") {
           createTemporaryVoiceMessage();
        } else {
           createVoiceMessage();
        }

        break;
     
     
     case "cancel-voice-recording":
        
        cancelVoiceMessageRecording();
        
        break;
     
     
     case "attachment":
        
        openAttachmentMenu();
        
        break;

        
    case "camera":

      openCamera();

      break;


    case "emoji":

      openEmojiPicker();

      break;

        
    case "cancel-reply":

      pendingReplyMessageId = null;
      activeMessageActionId = null;

      if (state.screen === "temporary-chat") {
        renderTemporaryChat(
          state.selectedTemporaryChatId
        );
      } else {
        renderGroupChat();
      }

      break;

        
    case "group-posts":

      state.postFilter =
        state.selectedGroup ||
        "all";

      state.screen =
        "posts";

      saveState();

      render();

      break;


    case "group-report":
        
        openReportForm("group");
        
        break;
     
     
    case "report-member":

      openReportForm(
        "person",
        actionTarget.dataset.reportMemberId,
        actionTarget.dataset.reportMemberName
      );

      break;


    case "export-chat":

      openTemporaryMemberPicker();

      break;


    /* ================================
       POSTS
       ================================= */

    case "create-post":

      openCreatePost();

      break;


    /* ================================
       SETTINGS
       ================================= */

    case "edit-profile":

      openEditProfile();

      break;


    case "about":

      openAbout();

      break;


    /* ================================
       SELECTION
       ================================= */

    case "select-all":

      selectAllVisible();

      break;


    case "clear-selection":

      unselectAllVisible();

      break;


    case "remove-selected":

      removeSelectedGroups();

      break;

  }

}


/* ---------------------------------------------------------
   NAVIGATION BACK
   --------------------------------------------------------- */

function trackSimpoChatScreenNavigation() {

  if (
    typeof state === "undefined" ||
    !state.screen
  ) {
    return;
  }

  const currentScreen = state.screen;

  function createNavigationEntry() {
    return {
      screen: state.screen,
      selectedGroup: state.selectedGroup || null,
      selectedTemporaryChatId:
        state.selectedTemporaryChatId || null,
      temporaryChatTab:
        state.temporaryChatTab || "messages",
      postFilter: state.postFilter || "all",
      scrollY:
        window.scrollY ||
        document.documentElement.scrollTop ||
        0
    };
  }

  if (
    !Array.isArray(
      window.simpoChatNavigationStack
    )
  ) {

    window.simpoChatNavigationStack = [
      createNavigationEntry()
    ];

    window.simpoChatLastTrackedScreen =
      currentScreen;

  }

  const navigationStack =
    window.simpoChatNavigationStack;

  // Create the initial Home history entries once.
  if (!window.simpoChatHistoryInitialized) {

    window.history.replaceState(
      { simpoChatHomeBase: true },
      "",
      window.location.href
    );

    window.history.pushState(
      { simpoChatBackGuard: true },
      "",
      window.location.href
    );

    window.simpoChatHistoryInitialized = true;

  }

  // Keep the current page's scroll position updated.
  if (
    !window.simpoChatScrollTrackingInstalled
  ) {

    window.simpoChatScrollTrackingInstalled = true;

    window.addEventListener(
      "scroll",
      () => {

        const stack =
          window.simpoChatNavigationStack;

        if (
          !Array.isArray(stack) ||
          !stack.length
        ) {
          return;
        }

        const currentEntry =
          stack[stack.length - 1];

        currentEntry.scrollY =
          window.scrollY ||
          document.documentElement.scrollTop ||
          0;

      },
      { passive: true }
    );

  }

  // Upgrade older history entries.
  for (
    let i = 0;
    i < navigationStack.length;
    i++
  ) {

    if (
      typeof navigationStack[i] === "string"
    ) {

      navigationStack[i] = {
        screen: navigationStack[i],
        selectedGroup: null,
        selectedTemporaryChatId: null,
        temporaryChatTab: "messages",
        postFilter: "all",
        scrollY: 0
      };

    }

  }

  // No screen change: update the current entry's context.
  if (
    currentScreen ===
    window.simpoChatLastTrackedScreen
  ) {

    if (navigationStack.length) {

      const currentEntry =
        navigationStack[
          navigationStack.length - 1
        ];

      currentEntry.selectedGroup =
        state.selectedGroup || null;

      currentEntry.selectedTemporaryChatId =
        state.selectedTemporaryChatId || null;

      currentEntry.temporaryChatTab =
        state.temporaryChatTab || "messages";

      currentEntry.postFilter =
        state.postFilter || "all";

    }

    return;
  }

  // A new screen was opened.
  // Add it to both navigation histories.
  navigationStack.push(
    createNavigationEntry()
  );

  window.history.pushState(
    { simpoChatScreenEntry: true },
    "",
    window.location.href
  );

  if (navigationStack.length > 50) {
    navigationStack.shift();
  }

  window.simpoChatLastTrackedScreen =
    currentScreen;
}


async function goBack() {

  // Close an open modal before leaving the page.
  if (
    typeof modalRoot !== "undefined" &&
    modalRoot.innerHTML.trim()
  ) {
    modalRoot.innerHTML = "";
    return;
  }

  // Invalidate any group-opening request still running.
  ++openGroupRequestVersion;

  // Mark group messages as read without blocking navigation.
  if (
    state.screen === "group-chat" &&
    state.selectedGroup
  ) {
    void markGroupAsRead(
      state.selectedGroup
    );
  }

  const navigationStack =
    window.simpoChatNavigationStack;

  // Remove the current screen and restore the previous one.
  if (
    Array.isArray(navigationStack) &&
    navigationStack.length > 1
  ) {

    navigationStack.pop();

    const previousEntry =
      navigationStack[
        navigationStack.length - 1
      ];

    state.screen =
      typeof previousEntry === "string"
        ? previousEntry
        : previousEntry.screen;

    if (typeof previousEntry !== "string") {

      state.selectedGroup =
        previousEntry.selectedGroup || null;

      state.selectedTemporaryChatId =
        previousEntry.selectedTemporaryChatId || null;

      state.temporaryChatTab =
        previousEntry.temporaryChatTab || "messages";

      state.postFilter =
        previousEntry.postFilter || "all";

    }

    window.simpoChatLastTrackedScreen =
      state.screen;

    requestAnimationFrame(() => {

      window.scrollTo(
        0,
        previousEntry?.scrollY || 0
      );

    });

  } else {

    state.screen = "home";

    window.simpoChatLastTrackedScreen =
      "home";

  }

  state.selectionMode = false;
  state.selectedItems = [];

  saveState();
  render();
}


/* ---------------------------------------------------------
   STAR GROUP
   --------------------------------------------------------- */

function toggleStarred(
  groupId
) {

  if (!groupId) {
    return;
  }


  const exists =
    state.starred.includes(
      groupId
    );


  if (exists) {

    state.starred =
      state.starred.filter(
        id =>
          id !== groupId
      );

  } else {

    state.starred.push(
      groupId
    );

  }


  saveState();

  modalRoot.innerHTML = "";

  render();
}


/* ---------------------------------------------------------
   ARCHIVE GROUP
   --------------------------------------------------------- */

function toggleArchived(
  groupId
) {

  if (!groupId) {
    return;
  }


  const exists =
    state.archived.includes(
      groupId
    );


  if (exists) {

    state.archived =
      state.archived.filter(
        id =>
          id !== groupId
      );

  } else {

    state.archived.push(
      groupId
    );

  }


  saveState();

  modalRoot.innerHTML = "";

  render();
}


/* ---------------------------------------------------------
   GROUP CALL
   --------------------------------------------------------- */

function startGroupCall(type) {
  const group = getGroup(state.selectedGroup);

  if (!group) return;

  // Creator and admins can start calls.
  if (!isGroupAdmin(group)) {
showSimpoCallNotice(
  "Only group admins can start a group call."
);
    return;
  }

  if (type !== "voice" && type !== "video") {
showSimpoCallNotice("Invalid call type.");
    return;
  }

  const maximum = type === "voice" ? 50 : 12;

  const members = safeArray(group.members).filter(
    member =>
      member &&
      member.id &&
      member.id !== state.currentUser.id
  );

  if (!members.length) {
showSimpoCallNotice(
  "There are no other group members to invite."
);
    return;
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close>
      <div class="modal">

        <div class="modal-head">
          <div class="modal-title">
            ${type === "video" ? "Video" : "Voice"} Call
          </div>

          <button class="close-btn" data-close>×</button>
        </div>

        <div class="call-start-card">

          <div class="call-icon">
            ${type === "video" ? "▣" : "☎"}
          </div>

          <h3>
            Start ${type === "video" ? "video" : "voice"} call
          </h3>

          <p>
            Choose members to invite.
            Maximum ${maximum} participants,
            including you.
          </p>

          <div class="member-list">
            ${
              members.map(member => `
                <label class="member-row call-member">
                  <input
                    type="checkbox"
                    value="${esc(member.id)}"
                  >

                  ${renderUserAvatar(member, "member-avatar")}

                  <span class="member-copy">
                    <strong>${esc(member.name)}</strong>
                  </span>
                </label>
              `).join("")
            }
          </div>

          <button
            class="primary-btn"
            data-action="confirm-call"
            data-call-type="${esc(type)}"
          >
            Start Call
          </button>

        </div>
      </div>
    </div>
  `;
}


/* ---------------------------------------------------------
   CONFIRM CALL
   --------------------------------------------------------- */

async function confirmGroupCall(type) {
  const button = document.querySelector(
    "[data-action='confirm-call']"
  );

  let callId = null;
  let group = null;

  if (button) {
    button.disabled = true;
    button.textContent = "Starting...";
  }

  try {
    const selected = [
      ...document.querySelectorAll(
        ".call-member input:checked"
      )
    ].map(input => input.value);

    if (!selected.length) {
      throw new Error("Select at least one member.");
    }

    group = getGroup(state.selectedGroup);

    if (!group) {
      throw new Error("Group not found.");
    }

    if (!isGroupAdmin(group)) {
      throw new Error(
        "Only group admins can start a group call."
      );
    }

    if (type !== "voice" && type !== "video") {
      throw new Error("Invalid call type.");
    }

    const maximum = type === "voice" ? 50 : 12;

    if (selected.length + 1 > maximum) {
      throw new Error(
        `A ${type} call allows a maximum of ${maximum} participants, including you.`
      );
    }

    const memberIds = new Set(
      safeArray(group.members).map(member => member.id)
    );

    if (selected.some(id => !memberIds.has(id))) {
      throw new Error(
        "One or more selected members are not in this group."
      );
    }

    // STEP 1: Create the call on the server.
    const startData = await callServiceRequest({
      action: "start_call",
      group_id: group.id,
      call_type: type,
      invited_user_ids: selected
    });

    const serverCall = Array.isArray(startData.call)
      ? startData.call[0]
      : startData.call;

    if (!serverCall) {
      throw new Error(
        "The server did not return call details."
      );
    }

    callId = serverCall.call_id || serverCall.id;

    if (!callId) {
      throw new Error(
        "The server did not return a valid call ID."
      );
    }

    // STEP 2: Join the call and obtain LiveKit credentials.
    const joinData = await callServiceRequest({
      action: "join_call",
      call_id: callId
    });

    // STEP 3: Save the active call context.
    activeCallContext = {
      id: callId,
      group,
      type,
      isHost: true
    };

    state.activeCalls = safeArray(state.activeCalls);

    state.activeCalls.push({
      id: callId,
      groupId: group.id,
      type,
      host: state.currentUser.id,
      members: [
        state.currentUser.id,
        ...selected
      ],
      createdAt: now(),
      serverCall
    });

    saveState();

    // STEP 4: Show the call screen and connect.
    modalRoot.innerHTML = "";

    renderLiveKitCallScreen();

    await connectLiveKitCall(joinData);

  } catch (error) {
    console.error(
      "SimpoChat call start failed:",
      error
    );

    // If the server created a call but joining failed,
    // end that call so it is not left active.
    if (callId) {
      try {
        await callServiceRequest({
          action: "end_call",
          call_id: callId
        });
      } catch (cleanupError) {
        console.error(
          "Call cleanup failed:",
          cleanupError
        );
      }
    }

    isLeavingLiveKitCall = true;

    if (activeLiveKitRoom) {
      try {
        await activeLiveKitRoom.disconnect();
      } catch (disconnectError) {
        console.error(
          "LiveKit disconnect failed:",
          disconnectError
        );
      }
    }

    activeLiveKitRoom = null;
    activeCallContext = null;

    document.body.classList.remove(
      "simpo-call-active"
    );

    if (callId) {
      state.activeCalls = safeArray(
        state.activeCalls
      ).filter(call => call.id !== callId);

      saveState();
    }

    isLeavingLiveKitCall = false;

    modalRoot.innerHTML = "";
    render();

showSimpoCallNotice(
  error.message ||
  "Something went wrong while starting the call."
);
  }
}


/* ---------------------------------------------------------
   ATTACHMENT MENU
   --------------------------------------------------------- */

function openAttachmentMenu() {

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop attachment-picker-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            Attachment
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <div class="menu-list">

          <button
            class="menu-item"
            data-action="camera"
          >

            <div class="menu-icon">
              📷
            </div>

            <div>

              <strong>
                Camera
              </strong>

              <span>
                Take a photo or video.
              </span>

            </div>

          </button>


          <button
            class="menu-item"
            data-action="choose-file"
          >
            <div class="menu-icon">
              📄
            </div>

            <div>
              <strong>
                Documents
              </strong>

              <span>
                Choose documents only from your device.
              </span>
            </div>
          </button>

          <button
            class="menu-item"
            data-action="choose-audio-file"
          >
            <div class="menu-icon">
              🎵
            </div>

            <div>
              <strong>
                Audio
              </strong>

              <span>
                Choose an audio file from your device.
              </span>
            </div>
          </button>

        </div>

      </div>

    </div>

  `;
}


/* ---------------------------------------------------------
   EMOJI PICKER
   --------------------------------------------------------- */

function openEmojiPicker() {

  const emojis = [
    "😀","😃","😄","😁","😆","😅","😂","🤣",
    "😊","😇","🙂","🙃","😉","😌","😍","🥰",
    "😘","😗","😙","😚","😋","😛","😝","😜",
    "🤪","🤨","🧐","🤓","😎","🤩","🥳","😏",
    "😢","😭","😤","😡","🤬","😱","😴","🤔",
    "🤗","🤭","🤫","🤥","😶","🙄","😬","😮",
    "👍","👎","👏","🙌","🙏","❤️","🔥","🎉",
    "💯","😂","🤣","😍","🥰","😘","💔","✨",
    "🎯","💪","👋","🤝","✌️","👌","❤️‍🔥","💜"
  ];

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop emoji-picker-backdrop"
      data-close
    >

      <div class="modal emoji-picker-modal">

        <div class="modal-head">

          <div class="modal-title">
            Emoji
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>

        <div class="emoji-grid">

          ${
            emojis
              .map(
                emoji => `
                  <button
                    type="button"
                    class="emoji-option"
                    data-emoji="${emoji}"
                  >
                    ${emoji}
                  </button>
                `
              )
              .join("")
          }

        </div>

      </div>

    </div>

  `;

  document
    .querySelectorAll("[data-emoji]")
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          const input =
            document.querySelector(
              "#messageInput"
            );

          if (!input) {
            return;
          }

          const emoji =
            button.dataset.emoji || "";

          const start =
            input.selectionStart ??
            input.value.length;

          const end =
            input.selectionEnd ??
            input.value.length;

          input.value =
            input.value.slice(0, start) +
            emoji +
            input.value.slice(end);

          const cursor =
            start + emoji.length;

          input.focus();

          input.setSelectionRange(
            cursor,
            cursor
          );

          modalRoot.innerHTML = "";

        }
      );

    });
}


/* ---------------------------------------------------------
   CAMERA
   --------------------------------------------------------- */

function openCamera() {

  modalRoot.innerHTML = `
    <div
      class="camera-screen"
      id="simpoCameraScreen"
    >

      <video
        id="simpoCameraVideo"
        class="camera-video"
        autoplay
        playsinline
        muted
      ></video>

      <div class="camera-overlay">

        <div class="camera-topbar">

          <button
            type="button"
            class="camera-close-btn"
            id="cameraCloseBtn"
            aria-label="Close camera"
          >
            ×
          </button>

          <div class="camera-title">
            Camera
          </div>

          <div class="camera-top-space"></div>

        </div>


        <div class="camera-bottom">

          <div
            class="camera-gallery-tray"
            id="cameraGalleryTray"
          >

            <div class="camera-gallery-handle"></div>

            <div class="camera-gallery-title">
            
            <div class="camera-gallery-title-left">
            
            <span>
            Gallery
            </span>
            
            <span id="cameraGalleryCount">
            0 selected
            </span>
            
            </div>
            
            
            <div class="camera-gallery-title-actions">

  <button
    type="button"
    class="camera-gallery-selection-btn"
    id="cameraGalleryRemove"
    hidden
  >
    Remove
  </button>

  <button
    type="button"
    class="camera-gallery-selection-btn"
    id="cameraGalleryPreview"
    hidden
  >
    Preview
  </button>

  <button
    type="button"
    class="camera-gallery-text-btn"
    id="cameraGalleryAddText"
  >
    Add text
  </button>

  <button
    type="button"
    class="camera-gallery-send-btn"
    id="cameraGallerySend"
  >
    Send
  </button>

</div>
            
            </div>
            
            <div
            class="camera-gallery-text-wrap"
            id="cameraGalleryTextWrap"
            hidden
            >
            
            <textarea
            id="cameraGalleryText"
            class="camera-gallery-text"
            rows="2"
            maxlength="1000"
            placeholder="Add a message..."
            aria-label="Message with pictures"
            ></textarea>
            
            </div>

            <div
              class="camera-gallery-items"
              id="cameraGalleryItems"
            >
              <button
                type="button"
                class="camera-gallery-add"
                id="cameraGalleryAdd"
                aria-label="Open phone gallery"
              >
                +
              </button>
            </div>

          </div>


          <div class="camera-controls">

            <button
              type="button"
              class="camera-shutter"
              id="cameraShutterBtn"
              aria-label="Take photo"
            >
              <span></span>
            </button>

          </div>

        </div>

      </div>

      <input
        type="file"
        id="cameraGalleryInput"
        accept="image/*"
        multiple
        hidden
      >

    </div>
  `;


  const video =
    document.querySelector(
      "#simpoCameraVideo"
    );

  const closeButton =
    document.querySelector(
      "#cameraCloseBtn"
    );

  const shutterButton =
    document.querySelector(
      "#cameraShutterBtn"
    );

  const galleryAdd =
    document.querySelector(
      "#cameraGalleryAdd"
    );
   
const galleryAddText =
  document.querySelector(
    "#cameraGalleryAddText"
  );

const gallerySend =
  document.querySelector(
    "#cameraGallerySend"
  );

const galleryTextWrap =
  document.querySelector(
    "#cameraGalleryTextWrap"
  );

const galleryText =
  document.querySelector(
    "#cameraGalleryText"
  );

  const galleryInput =
    document.querySelector(
      "#cameraGalleryInput"
    );

  const galleryTray =
    document.querySelector(
      "#cameraGalleryTray"
    );


  /* -------------------------------------------------------
     CLOSE CAMERA
     ------------------------------------------------------- */

  function closeCamera() {

    if (activeCameraStream) {

      activeCameraStream
        .getTracks()
        .forEach(
          track => track.stop()
        );

      activeCameraStream = null;

    }

    cameraMediaItems = [];

    modalRoot.innerHTML = "";

  }


  /* -------------------------------------------------------
     OPEN PHONE GALLERY
     ------------------------------------------------------- */

  function openPhoneGallery() {

    galleryInput.click();

  }


  /* -------------------------------------------------------
     ADD GALLERY FILES
     ------------------------------------------------------- */

  function addGalleryFiles(files) {

    const selectedFiles =
      Array.from(files || [])
        .filter(
          file =>
            file.type.startsWith(
              "image/"
            )
        );


    selectedFiles.forEach(file => {

      cameraMediaItems.push({

        id: uid("camera-media"),

        type: "image",

        name: file.name,

        url:
          URL.createObjectURL(
            file
          ),

        source: "gallery",

        file

      });

    });


    renderCameraGallery();

  }


  /* -------------------------------------------------------
     TAKE PHOTO
     ------------------------------------------------------- */

  function capturePhoto() {

    if (
      !video ||
      video.readyState < 2
    ) {
      return;
    }


    const canvas =
      document.createElement(
        "canvas"
      );


    canvas.width =
      video.videoWidth;

    canvas.height =
      video.videoHeight;


    const context =
      canvas.getContext(
        "2d"
      );


    if (!context) {
      return;
    }


    context.drawImage(
      video,
      0,
      0,
      canvas.width,
      canvas.height
    );


    canvas.toBlob(
      blob => {

        if (!blob) {
          return;
        }


        const file =
          new File(
            [blob],
            `simpochat-${Date.now()}.jpg`,
            {
              type:
                "image/jpeg"
            }
          );


        cameraMediaItems.push({

          id:
            uid("camera-media"),

          type:
            "image",

          name:
            file.name,

          url:
            URL.createObjectURL(
              blob
            ),

          source:
            "camera",

          file

        });


        renderCameraGallery();

      },
      "image/jpeg",
      0.92
    );

  }


  /* -------------------------------------------------------
     RENDER CAMERA GALLERY
     ------------------------------------------------------- */

   function renderCameraGallery() {

  const items =
    document.querySelector(
      "#cameraGalleryItems"
    );

  const count =
    document.querySelector(
      "#cameraGalleryCount"
    );


  if (!items || !count) {
    return;
  }


  const selectedCount =
    cameraMediaItems.filter(
      item => item.selected
    ).length;


  const removeButton =
    document.querySelector(
      "#cameraGalleryRemove"
    );

  const previewButton =
    document.querySelector(
      "#cameraGalleryPreview"
    );


  if (removeButton) {
    removeButton.hidden =
      selectedCount === 0;
  }


  if (previewButton) {
    previewButton.hidden =
      selectedCount === 0;
  }


  count.textContent =
    selectedCount
      ? `${selectedCount} selected`
      : `${cameraMediaItems.length} added`;


  items.innerHTML = `


    <button
      type="button"
      class="camera-gallery-add"
      id="cameraGalleryAdd"
      aria-label="Open phone gallery"
    >
      +
    </button>


    ${cameraMediaItems
      .map(
        item => `

          <div
            class="camera-gallery-thumb ${
              item.selected
                ? "selected"
                : ""
            }"
            data-camera-media-id="${esc(
              item.id
            )}"
            title="${esc(item.name)}"
          >

            <img
              src="${esc(item.url)}"
              alt=""
            >

            <span
              class="camera-gallery-source"
            >
              ${
                item.source ===
                "camera"
                  ? "●"
                  : ""
              }
            </span>

          </div>

        `
      )
      .join("")}

  `;


  const newGalleryAdd =
    document.querySelector(
      "#cameraGalleryAdd"
    );


  newGalleryAdd?.addEventListener(
    "click",
    openPhoneGallery
  );


  /* =======================================================
     LONG PRESS + TOUCH DRAG REORDER
     ======================================================= */

  let pressTimer = null;

  let dragMediaId = null;

  let draggedThumb = null;

  let dragTargetThumb = null;

  let isDragging = false;

  let suppressClick = false;


  function clearPressTimer() {

    if (pressTimer) {

      clearTimeout(
        pressTimer
      );

      pressTimer = null;

    }

  }


  function getThumbFromPoint(
    clientX,
    clientY
  ) {

    const element =
      document.elementFromPoint(
        clientX,
        clientY
      );


    return element?.closest(
      ".camera-gallery-thumb"
    );

  }


  /*
   * Change the order without
   * rebuilding the gallery.
   */
  function reorderMediaInPlace(
    draggedId,
    targetId,
    draggedElement,
    targetElement
  ) {

    if (
      !draggedId ||
      !targetId ||
      draggedId === targetId ||
      !draggedElement ||
      !targetElement
    ) {
      return;
    }


    const fromIndex =
      cameraMediaItems.findIndex(
        item =>
          item.id ===
          draggedId
      );


    const toIndex =
      cameraMediaItems.findIndex(
        item =>
          item.id ===
          targetId
      );


    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex === toIndex
    ) {
      return;
    }


    const moved =
      cameraMediaItems.splice(
        fromIndex,
        1
      )[0];


    cameraMediaItems.splice(
      toIndex,
      0,
      moved
    );


    /*
     * Move the actual DOM element
     * instead of rebuilding everything.
     */
    if (fromIndex < toIndex) {

      targetElement.after(
        draggedElement
      );

    } else {

      targetElement.before(
        draggedElement
      );

    }

  }


  items
    .querySelectorAll(
      ".camera-gallery-thumb"
    )
    .forEach(
      thumb => {

        const mediaId =
          thumb.dataset
            .cameraMediaId;


        let startX = 0;

        let startY = 0;


        const startPress =
          event => {

            const point =
              event.touches?.[0] ||
              event;


            startX =
              point.clientX;

            startY =
              point.clientY;


            clearPressTimer();


            pressTimer =
              setTimeout(
                () => {

                  const item =
                    cameraMediaItems
                      .find(
                        media =>
                          media.id ===
                          mediaId
                      );


                  if (!item) {
                    return;
                  }


                  dragMediaId =
                    mediaId;

                  draggedThumb =
                    thumb;

                  dragTargetThumb =
                    null;

                                    /*
                   * Long-press selects the picture
                   * and immediately enters rearrange mode.
                   */
                  item.selected = true;

                  isDragging =
                    true;

                  suppressClick =
                    true;


                  thumb.classList.add(
                    "selected"
                  );

                  thumb.classList.add(
                    "dragging"
                  );


                  items.classList.add(
                    "reordering"
                  );

                },
                500
              );

          };


        const movePress =
          event => {

            const point =
              event.touches?.[0] ||
              event;


            const dx =
              Math.abs(
                point.clientX -
                startX
              );


            const dy =
              Math.abs(
                point.clientY -
                startY
              );


            /*
             * Before long-press:
             * allow normal scrolling.
             */
            if (
              !isDragging &&
              (
                dx > 10 ||
                dy > 10
              )
            ) {

              clearPressTimer();

              return;

            }


            if (!isDragging) {
              return;
            }


            /*
             * Once dragging has started,
             * stop the browser from scrolling
             * the page underneath.
             */
            event.preventDefault();


            const target =
              getThumbFromPoint(
                point.clientX,
                point.clientY
              );


            if (!target) {
              return;
            }


            const targetId =
              target.dataset
                .cameraMediaId;


            if (
              !targetId ||
              targetId ===
                dragMediaId
            ) {
              return;
            }


            /*
             * Highlight the thumbnail
             * we are moving toward.
             */
            if (
              dragTargetThumb !==
              target
            ) {

              if (
                dragTargetThumb
              ) {

                dragTargetThumb
                  .classList
                  .remove(
                    "drag-target"
                  );

              }


              dragTargetThumb =
                target;


              dragTargetThumb
                .classList
                .add(
                  "drag-target"
                );

            }


            /*
             * Change the actual order
             * without rebuilding the gallery.
             */
            reorderMediaInPlace(
              dragMediaId,
              targetId,
              draggedThumb,
              target
            );

          };


        const endPress =
          () => {

            clearPressTimer();


            const wasDragging =
              isDragging;


            if (
              draggedThumb
            ) {

              draggedThumb
                .classList
                .remove(
                  "dragging"
                );

            }


            if (
              dragTargetThumb
            ) {

              dragTargetThumb
                .classList
                .remove(
                  "drag-target"
                );

            }


            items.classList.remove(
              "reordering"
            );


            if (wasDragging) {

              isDragging =
                false;

              dragMediaId =
                null;

              draggedThumb =
                null;

              dragTargetThumb =
                null;

              suppressClick =
                true;


              /*
               * Rebuild only once,
               * after the drag is finished.
               */
              renderCameraGallery();


              setTimeout(
                () => {

                  suppressClick =
                    false;

                },
                100
              );

              return;

            }


            dragMediaId =
              null;

            draggedThumb =
              null;

            dragTargetThumb =
              null;

          };


        thumb.addEventListener(
          "touchstart",
          startPress,
          {
            passive: false
          }
        );


        thumb.addEventListener(
          "touchmove",
          movePress,
          {
            passive: false
          }
        );


        thumb.addEventListener(
          "touchend",
          endPress
        );
         
         
         thumb.addEventListener(
            "touchcancel",
            endPress
         );
         
         /*
         * Stop Android/Chrome's native
         * long-press image menu.
         */
         thumb.addEventListener(
            "contextmenu",
            event => {
               event.preventDefault();
               event.stopPropagation();
            }
         );


        thumb.addEventListener(
          "mousedown",
          startPress
        );


        thumb.addEventListener(
          "mousemove",
          movePress
        );


        thumb.addEventListener(
          "mouseup",
          endPress
        );


        thumb.addEventListener(
          "mouseleave",
          () => {

            if (!isDragging) {

              clearPressTimer();

            }

          }
        );


        thumb.addEventListener(
          "click",
          () => {

            if (suppressClick) {
              return;
            }


            const item =
              cameraMediaItems
                .find(
                  media =>
                    media.id ===
                    mediaId
                );


            if (!item) {
              return;
            }


            /*
             * Once selection mode
             * has started, normal taps
             * select/deselect pictures.
             */
            if (
              cameraMediaItems
                .some(
                  media =>
                    media.selected
                )
            ) {

              item.selected =
                !item.selected;


              renderCameraGallery();

            }

          }
        );

      }
    );
 }


  /* =======================================================
     REMOVE SELECTED
     ======================================================= */

  const removeButton =
    document.querySelector(
      "#cameraGalleryRemove"
    );


  removeButton?.addEventListener(
    "click",
    () => {

      cameraMediaItems =
        cameraMediaItems.filter(
          item =>
            !item.selected
        );


      renderCameraGallery();

    }
  );


  /* =======================================================
     PREVIEW SELECTED
     ======================================================= */

  const previewButton =
    document.querySelector(
      "#cameraGalleryPreview"
    );


  previewButton?.addEventListener(
    "click",
    () => {

      const selected =
        cameraMediaItems.filter(
          item =>
            item.selected
        );


      if (!selected.length) {
        return;
      }


      const previewItem =
        selected[0];


      modalRoot.innerHTML = `

        <div
          class="camera-preview-screen"
        >

          <button
            type="button"
            class="camera-preview-close"
            id="cameraPreviewClose"
            aria-label="Close preview"
          >
            ×
          </button>

          <img
            class="camera-preview-image"
            src="${esc(
              previewItem.url
            )}"
            alt=""
          >

        </div>

      `;


      document
  .querySelector(
    "#cameraPreviewClose"
  )
  ?.addEventListener(
    "click",
    () => {

      /*
       * Stop the old camera stream before
       * rebuilding the Camera screen.
       *
       * Do NOT clear cameraMediaItems.
       * Those pictures must remain in Gallery.
       */
      if (activeCameraStream) {

        activeCameraStream
          .getTracks()
          .forEach(
            track => track.stop()
          );

        activeCameraStream =
          null;
      }


      openCamera();


      /*
       * openCamera() rebuilds the Camera DOM.
       * Render the existing pictures back
       * into the Gallery.
       */
      renderCameraGallery();

    }
  );

    }
  );

        /* =======================================================
     SEND CAMERA MEDIA
     ======================================================= */

  const sendButton =
    document.querySelector(
      "#cameraGallerySend"
    );


  sendButton?.addEventListener(
    "click",
    () => {

      sendCameraMediaMessage();

    }
  );



  /* -------------------------------------------------------
     BUTTON EVENTS
     ------------------------------------------------------- */

  closeButton?.addEventListener(
    "click",
    closeCamera
  );


  shutterButton?.addEventListener(
    "click",
    capturePhoto
  );


  galleryAdd?.addEventListener(
    "click",
    openPhoneGallery
  );


  galleryAddText?.addEventListener(
     "click",
     () => {

    if (!galleryTextWrap) {
      return;
    }

    galleryTextWrap.hidden =
      !galleryTextWrap.hidden;

    if (
      !galleryTextWrap.hidden &&
      galleryText
    ) {
      galleryText.focus();
    }

  }
);


  galleryInput?.addEventListener(
    "change",
    () => {

      addGalleryFiles(
        galleryInput.files
      );

      galleryInput.value = "";

    }
  );


  /* -------------------------------------------------------
     SWIPE-UP / TAP GALLERY TRAY
     ------------------------------------------------------- */

  let touchStartY = 0;


  galleryTray?.addEventListener(
    "touchstart",
    event => {

      touchStartY =
        event.touches[0]?.clientY || 0;

    },
    {
      passive: true
    }
  );


  galleryTray?.addEventListener(
    "touchend",
    event => {

      const touchEndY =
        event.changedTouches[0]?.clientY || 0;

      const distance =
        touchStartY -
        touchEndY;


      if (distance > 35) {
        openPhoneGallery();
      }

    },
    {
      passive: true
    }
  );


  /* -------------------------------------------------------
     OPEN PHONE CAMERA
     ------------------------------------------------------- */

  if (
    !navigator.mediaDevices ||
    !navigator.mediaDevices.getUserMedia
  ) {

    openPhoneGallery();

    return;

  }


  navigator.mediaDevices
    .getUserMedia({
      video: {
        facingMode: {
          ideal: "environment"
        }
      },
      audio: false
    })
    .then(stream => {

      activeCameraStream =
        stream;

      video.srcObject =
        stream;

    })
    .catch(error => {

      console.warn(
        "SimpoChat camera access:",
        error
      );

      openPhoneGallery();

    });

}


/* ---------------------------------------------------------
   FILE PICKER
   --------------------------------------------------------- */

function simpoFormatDocumentSize(bytes) {
  if (bytes < 1024 * 1024) {
    return Math.max(1, Math.round(bytes / 1024)) + " KB";
  }

  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}


async function simpoUploadAndSendDocument(messageId) {

  const upload =
    pendingDocumentUploads.get(messageId);

  if (!upload) return;

  const messages =
    safeArray(state.messages[upload.groupId]);

  const localMessage =
    messages.find(message => message.id === messageId);

  if (!localMessage) return;

  try {

    const file = upload.file;

    if (!file) {
      throw new Error("Document is unavailable.");
    }

    // 1. Request a secure upload URL.

    const prepared =
      await simpoChatPostRequest(
        "create_chat_document_upload",
        {
          group_id: upload.groupId,
          file_name: file.name,
          file_size: file.size,
          content_type:
            file.type || "application/octet-stream"
        }
      );

    if (!prepared.signed_url || !prepared.public_url) {
      throw new Error("Unable to prepare document upload.");
    }

    // 2. Upload directly to Supabase Storage.

    const response =
      await fetch(prepared.signed_url, {
        method: "PUT",

        headers: {
          "Content-Type":
            file.type || "application/octet-stream"
        },

        body: file
      });

    if (!response.ok) {
      throw new Error("Document upload failed.");
    }

    // 3. Save the document as a group message.

    const documentInfo = {
      url: prepared.public_url,
      path: prepared.path,
      name: file.name,
      size: file.size,
      mime_type:
        file.type || "application/octet-stream"
    };

    const saved =
      await simpoChatPostRequest(
        "send_message",
        {
          group_id: upload.groupId,
          client_message_id: messageId,
          content_type: "document",
          document: documentInfo,
          reply_to: upload.replyTo || null
        }
      );

    const remote = saved.message || {};

    // 4. Replace the temporary message.

    Object.assign(localMessage, {

      id: remote.id || messageId,

      member:
        remote.sender_id || state.currentUser.id,
      
      type:
         String(file.type || "").toLowerCase().startsWith("audio/")
         ? "audio-file"
         : "document",

      document: documentInfo,

      createdAt:
        remote.created_at || localMessage.createdAt,

      replyTo:
        remote.reply_to || upload.replyTo || null,

      pending: false,

      failed: false

    });

    pendingDocumentUploads.delete(messageId);

    saveState();

    if (
      state.screen === "group-chat" &&
      state.selectedGroup === upload.groupId
    ) {
      renderGroupChat();
    }

  } catch (error) {

    console.error(
      "SimpoChat document upload failed:",
      error
    );

    localMessage.pending = false;
    localMessage.failed = true;

    saveState();

    if (
      state.screen === "group-chat" &&
      state.selectedGroup === upload.groupId
    ) {
      renderGroupChat();
    }

  }

}


function queueDocumentFiles(files) {

  const group = getGroup(state.selectedGroup);

  if (!group) return;

  const selectedFiles = Array.from(files || []);

  if (!selectedFiles.length) return;

  let replyTo = pendingReplyMessageId;

  pendingReplyMessageId = null;

  const queuedIds = [];

  for (const file of selectedFiles) {

    if (file.size > 25 * 1024 * 1024) {

      alert(
        file.name + " is larger than the 25 MB limit."
      );

      continue;
    }

    const messageId = uid("document-pending");

    const localMessage = {

      id: messageId,

      member: state.currentUser.id,
    
       type:
          String(file.type || "").toLowerCase().startsWith("audio/")
          ? "audio-file"
          : "document",

      document: {
        name: file.name,
        size: file.size,
        mime_type: file.type || "application/octet-stream",
        url: ""
      },

      text: "",

      createdAt: new Date().toISOString(),

      read: true,

      replyTo,

      pending: true,

      failed: false

    };

    pendingDocumentUploads.set(messageId, {

      file,

      groupId: group.id,

      replyTo

    });

    if (!state.messages[group.id]) {
      state.messages[group.id] = [];
    }

    state.messages[group.id].push(localMessage);

    queuedIds.push(messageId);

    replyTo = null;

  }

  activeMessageActionId = null;

  saveState();

  // Show all selected documents immediately.

  renderGroupChat();

  // Upload independently in the background.

  queuedIds.forEach(messageId => {

    void simpoUploadAndSendDocument(messageId);

  });

}



function simpoIsAudioDeviceFile(file) {
  const name = String(file?.name || "").toLowerCase();
  const mimeType = String(file?.type || "").toLowerCase();

  const audioExtensions = [
    ".aac", ".aif", ".aiff", ".alac", ".amr", ".flac",
    ".m4a", ".mid", ".midi", ".mp3", ".oga", ".ogg",
    ".opus", ".wav", ".weba", ".wma"
  ];

  return (
    mimeType.startsWith("audio/") ||
    audioExtensions.some(extension => name.endsWith(extension))
  );
}


function simpoIsVideoDeviceFile(file) {
  const name = String(file?.name || "").toLowerCase();
  const mimeType = String(file?.type || "").toLowerCase();

  const videoExtensions = [
    ".3gp", ".avi", ".m2v", ".m4v", ".mkv", ".mov",
    ".mp4", ".mpeg", ".mpg", ".mts", ".webm", ".wmv"
  ];

  return (
    mimeType.startsWith("video/") ||
    videoExtensions.some(extension => name.endsWith(extension))
  );
}


function openFilePicker() {
  const input = document.createElement("input");

  input.type = "file";
  input.multiple = true;
  input.accept = "*/*";

  input.addEventListener("change", () => {
    const selectedFiles = Array.from(input.files || []);

    const rejectedFiles = selectedFiles.filter(
      file =>
        simpoIsAudioDeviceFile(file) ||
        simpoIsVideoDeviceFile(file)
    );

    const files = selectedFiles.filter(
      file =>
        !simpoIsAudioDeviceFile(file) &&
        !simpoIsVideoDeviceFile(file)
    );

    if (rejectedFiles.length) {
      alert(
        "Audio and video files cannot be sent as documents. Use the Audio button for audio files."
      );
    }

    if (files.length) {
      queueDocumentFiles(files);
    }

    input.value = "";
  });

  input.click();
}


function openAudioFilePicker() {
  const input = document.createElement("input");

  input.type = "file";
  input.multiple = true;
  input.accept = "audio/*";

  input.addEventListener("change", () => {
    const selectedFiles = Array.from(input.files || []);

    const files = selectedFiles.filter(
      file =>
        simpoIsAudioDeviceFile(file) &&
        !simpoIsVideoDeviceFile(file)
    );

    if (files.length !== selectedFiles.length) {
      alert(
        "The Audio button accepts audio files only. Video and other files were not added."
      );
    }

    if (files.length) {
      queueDocumentFiles(files);
    }

    input.value = "";
  });

  input.click();
}


/* ---------------------------------------------------------
   REPORT FORM
   --------------------------------------------------------- */

function openReportForm(
  reportType = "group",
  reportedUserId = "",
  reportedUserName = ""
) {

  const isDirectProfileReport =
    reportType === "person" &&
    Boolean(reportedUserName);

  const group = isDirectProfileReport
    ? null
    : getGroup(state.selectedGroup);

  if (!group && !isDirectProfileReport) {
    alert("Unable to identify this group.");
    return;
  }

  const reportedMember =
    reportType === "person"
      ? (
          isDirectProfileReport
            ? {
                id: reportedUserId,
                name: reportedUserName
              }
            : getMember(group, reportedUserId)
        )
      : null;

  if (reportType === "person" && !reportedMember) {
    alert("Unable to identify the reported member.");
    return;
  }
   
  modalRoot.innerHTML = `

    
    <div class="modal-backdrop simpo-report-backdrop" data-close>

        
      <div class="modal simpo-report-modal">

        <div class="modal-head">

          <div class="modal-title">
            Report ${reportType === "person" ? "Member" : "Group"}
          </div>

          
          <button type="button" class="close-btn" data-close aria-label="Close report form">×</button>
        </div>

        <p class="form-note">
          ${reportType === "person"
            ? `You are reporting ${esc(reportedMember.name)}.`
            : `You are reporting ${esc(group.name)}.`}
        </p>

        <form id="simpo-report-form" class="simpo-report-form">

          <label>Report category</label>

          <select name="reason" required class="form-input simpo-report-input">
            <option value="">Select a reason</option>
            <option value="harassment">Harassment</option>
            <option value="bullying">Bullying</option>
            <option value="spam">Spam</option>
            <option value="inappropriate_content">Inappropriate content</option>
            <option value="hate_or_discrimination">Hate or discrimination</option>
            <option value="threats_or_violence">Threats or violence</option>
            <option value="scam_or_fraud">Scam or fraud</option>
            <option value="impersonation">Impersonation</option>
            <option value="other">Other</option>
          </select>

          <label>Explain what happened</label>

          <textarea
            name="description"
            class="form-input simpo-report-input"
            rows="5"
            minlength="10"
            maxlength="3000"
            placeholder="Describe the incident in detail..."
            required
          ></textarea>

          <label>Evidence link (optional)</label>

          <input
            type="url"
            name="evidence_url"
            class="form-input simpo-report-input"
            placeholder="https://..."
          >

          <p class="form-note">
            Your report will be reviewed by SimpoChat administration.
            Submitting a report does not automatically punish anyone.
          </p>

          <button
            type="submit"
            class="primary-btn"
            id="simpo-report-submit"
          >
            Submit Report
          </button>

          <button
            type="button"
            class="secondary-btn"
            data-close
          >
            Cancel
          </button>

        </form>

      </div>

    </div>

  `;

  const form = modalRoot.querySelector("#simpo-report-form");

  form.addEventListener("submit", async event => {

    event.preventDefault();

    const sessionToken =
      localStorage.getItem(SESSION_TOKEN_KEY);

    if (!sessionToken) {
      alert("Please sign in again.");
      return;
    }

    const formData = new FormData(form);

    const submitButton =
      modalRoot.querySelector("#simpo-report-submit");

    submitButton.disabled = true;
    submitButton.textContent = "Submitting...";

    try {

      const response = await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action: "create_report",

            report_type: reportType,

            group_id: group ? group.id : null,

            reported_user_id:
              reportType === "person"
                ? reportedUserId
                : null,

            reason: formData.get("reason"),

            description:
              String(formData.get("description") || "").trim(),

            evidence_url:
              String(formData.get("evidence_url") || "").trim()
          })
        }
      );

      const result = await response.json();

      if (!response.ok || !result.allowed) {
        throw new Error(
          result.message || "Unable to submit report."
        );
      }

      modalRoot.innerHTML = `

        <div class="modal-backdrop">

          <div class="modal">

            <div class="modal-title">
              Report Submitted
            </div>

            <div class="empty-icon">✓</div>

            <p class="form-note">
              Thank you. Your report has been received
              and is awaiting administrative review.
            </p>

            <button
              class="primary-btn"
              data-close
            >
              Done
            </button>

          </div>

        </div>

      `;

    } catch (error) {

      console.error("Report submission failed:", error);

      alert(error.message || "Unable to submit report.");

      submitButton.disabled = false;
      submitButton.textContent = "Submit Report";

    }

  });

}


/* ---------------------------------------------------------
   TEMPORARY CHAT MEMBER PICKER
   --------------------------------------------------------- */

function openTemporaryMemberPicker() {

  const group =
    getGroup(
      state.selectedGroup
    );


  if (!group) {
    return;
  }


  const members =
    group.members.filter(
      member =>
        member.id !==
        state.currentUser.id
    );


  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div class="modal">

        <div class="modal-head">

          <div class="modal-title">
            Temporary Chat
          </div>

          <button
            class="close-btn"
            data-close
          >
            ×
          </button>

        </div>


        <p class="form-note">
          Select a member to send a temporary
          chat invitation.
        </p>


        <div class="member-list">

          ${
            members.length
              ? members
                  .map(
                    member => `

                      <button
                        class="member-row"
                        data-member-id="${esc(
                          member.id
                        )}"
                      >

                        ${renderUserAvatar(
                           member,
                           "member-avatar"
                        )}

                        <span class="member-copy">

                          <strong>
                            ${esc(
                              member.name
                            )}
                          </strong>

                          <span>
                            Send invitation
                          </span>

                        </span>

                      </button>

                    `
                  )
                  .join("")
              : `
                <div class="empty">

                  <h3>
                    No other members
                  </h3>

                  <p>
                    There are no other members
                    available in this group.
                  </p>

                </div>
              `
          }

        </div>

      </div>

    </div>

  `;
}


/* ---------------------------------------------------------
   ACCEPT TEMPORARY CHAT INVITE
   --------------------------------------------------------- */

async function acceptTemporaryChatInvite(inviteId) {

  const invite = safeArray(
    state.temporaryInvites
  ).find(item =>
    item.id === inviteId &&
    item.to === state.currentUser.id &&
    item.status === "pending"
  );

  if (!invite) return;

  try {

    const data = await temporaryChatRequest(
      "respond_temporary_invite",
      {
        invite_id: inviteId,
        decision: "accepted"
      }
    );

    const conversation = data.conversation;

    if (!conversation?.id) {
      throw new Error(
        "The private conversation was not created."
      );
    }

    const member = {
      id: invite.from,
      name: invite.fromName || "Member",
      avatarImage: invite.fromAvatarUrl || "",
      avatar: (invite.fromName || "M").charAt(0).toUpperCase(),
      hue: randomHue()
    };

    const chat = {
      id: conversation.id,
      conversationId: conversation.id,
      memberId: member.id,
      memberName: member.name,
      member,
      avatarImage: member.avatarImage,
      groupId: invite.groupId || null,
      createdAt: conversation.created_at || now(),
      status: "active"
    };

    state.temporaryChats = safeArray(
      state.temporaryChats
    ).filter(item => item.id !== chat.id);

    state.temporaryChats.unshift(chat);

    state.temporaryInvites = safeArray(
      state.temporaryInvites
    ).filter(item => item.id !== inviteId);

    state.selectedTemporaryChatId = conversation.id;

    state.screen = "temporary-chat";

    saveState();

    render();

  } catch (error) {

    console.error(error);

    alert(error.message || "Unable to accept invitation.");

  }

}

/* FINISH TEMPORARY CHAT */

async function finishTemporaryChat() {

  const conversationId =
    state.selectedTemporaryChatId;

  if (!conversationId) return;

  if (!await simpoConfirm(
     "Finish this chat? Your private conversation and its messages will be deleted."
  )) return;

  try {

    await temporaryChatRequest(
      "finish_temporary_chat",
      {
        conversation_id: conversationId
      }
    );

    state.temporaryChats = safeArray(
      state.temporaryChats
    ).filter(chat => chat.id !== conversationId);

    delete state.messages[conversationId];

    state.selectedTemporaryChatId = null;
    state.screen = "temporary-chat-inbox";

    saveState();
    render();

  } catch (error) {

    alert(error.message || "Unable to finish chat.");

  }

}

/* MUTE TEMPORARY CHAT INVITER */

async function muteTemporaryInviter(userId) {

  if (!userId) return;

  if (!await simpoConfirm(
     "Stop this member from sending you Temporary Chat invitations?"
  )) return;

  try {

    await temporaryChatRequest(
      "mute_temporary_inviter",
      {
        user_id: userId
      }
    );

    state.temporaryInvites = safeArray(
      state.temporaryInvites
    ).filter(invite => invite.from !== userId);

    saveState();
    render();

    alert("Member muted successfully.");

  } catch (error) {

    alert(error.message || "Unable to mute member.");

  }

}


/* ---------------------------------------------------------
   REJECT TEMPORARY CHAT INVITE
   --------------------------------------------------------- */

async function rejectTemporaryChatInvite(
  inviteId
) {

  const invite =
    safeArray(
      state.temporaryInvites
    ).find(
      item =>
        item.id === inviteId &&
        item.to ===
          state.currentUser.id &&
        item.status ===
          "pending"
    );

  if (!invite) {
    return;
  }

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {
    alert(
      "Your SimpoChat session is not available. Please try again."
    );
    return;
  }

  try {

    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            "Authorization":
              `Bearer ${sessionToken}`
          },

          body: JSON.stringify({
            action:
              "respond_temporary_invite",

            invite_id:
              inviteId,

            decision:
              "rejected"
          })
        }
      );

    const data =
      await response.json();

    if (
      !response.ok ||
      data.allowed !== true
    ) {
      throw new Error(
        data.message ||
        "Unable to reject invitation."
      );
    }

    invite.status =
      "rejected";

    saveState();

    render();

  } catch (error) {

    console.error(
      "SimpoChat temporary invite reject failed:",
      error
    );

    alert(
      error?.message ||
      "Unable to reject invitation."
    );

  }

}


/* ---------------------------------------------------------
   TEMPORARY CHAT INVITE
   --------------------------------------------------------- */

async function sendTemporaryChatInvite(
  memberId,
  groupId
) {
  const member =
    findMemberAcrossGroups(memberId);

  if (!member) return;

  const sessionToken =
    localStorage.getItem(
      SESSION_TOKEN_KEY
    );

  if (!sessionToken) {
    alert(
      "Your SimpoChat session is not available. Please try again."
    );
    return;
  }

  try {
    const response =
      await fetch(
        SIMPOCHAT_ACCESS_URL,
        {
          method: "POST",
          headers: {
            "Content-Type":
              "application/json",
            "Authorization":
              `Bearer ${sessionToken}`
          },
          body: JSON.stringify({
            action:
              "send_temporary_invite",
            to_user_id:
              member.id,
            group_id:
              groupId || null
          })
        }
      );

    const data =
      await response.json();

    if (
      !response.ok ||
      data.allowed !== true
    ) {
      throw new Error(
        data.message ||
        "Unable to send temporary chat invitation."
      );
    }

    state.temporaryInvites =
      safeArray(
        state.temporaryInvites
      );

    if (data.invite) {
      const index =
        state.temporaryInvites.findIndex(
          invite =>
            invite.id ===
            data.invite.id
        );

      if (index >= 0) {
        state.temporaryInvites[index] =
          data.invite;
      } else {
        state.temporaryInvites.push(
          data.invite
        );
      }
    }

    saveState();

    modalRoot.innerHTML = "";

    alert(
      `Temporary chat invitation sent to ${member.name}.`
    );

  } catch (error) {
    console.error(
      "SimpoChat temporary invite failed:",
      error
    );

    alert(
      error?.message ||
      "Unable to send temporary chat invitation."
    );
  }
}


/* ---------------------------------------------------------
   CLEAN EXPIRED CONTENT
   --------------------------------------------------------- */

function cleanupExpired() {

  const cutoff =
    Date.now() -
    TWO_DAYS_MS;


  /*
   * Posts
   */

  state.posts =
    safeArray(
      state.posts
    ).filter(
      post =>
        Number(
          post.createdAt
        ) > cutoff
    );


  /*
   * Messages
   */

  Object.keys(
    state.messages || {}
  )
    .forEach(
      groupId => {

                state.messages[groupId] =
          safeArray(
            state.messages[groupId]
          ).filter(
            message => {
              const createdAtMs =
                typeof message.createdAt ===
                "number"
                  ? message.createdAt
                  : new Date(
                      message.createdAt
                    ).getTime();

              return (
                Number.isFinite(createdAtMs) &&
                createdAtMs > cutoff
              );
            }
          );

      }
    );


  /*
   * Temporary invitations
   */

  state.temporaryInvites =
    safeArray(
      state.temporaryInvites
    ).filter(
      invite =>
        Number(
          invite.createdAt
        ) > cutoff
    );


  saveState();
}


/* ---------------------------------------------------------
   POST CREATION BUTTON
   --------------------------------------------------------- */

function createPostButton() {

  openCreatePost();

}


/* ---------------------------------------------------------
   SELECTION HEADER
   --------------------------------------------------------- */

function renderSelectionHeader() {

  if (
    !state.selectionMode
  ) {
    return "";
  }


  return `

    <div class="selection-header">

      <button
        class="icon-btn"
        data-action="clear-selection"
      >
        ×
      </button>


      <strong>
        ${
          state.selectedItems.length
        }
        selected
      </strong>


      <button
        class="icon-btn"
        data-action="select-all"
      >
        All
      </button>


      <button
        class="icon-btn danger-icon"
        data-action="remove-selected"
      >
        Delete
      </button>

    </div>

  `;
}


/* ---------------------------------------------------------
   CONFIRM CALL ROUTE
   --------------------------------------------------------- */

document.addEventListener(
  "click",
  event => {

    const button =
      event.target.closest(
        "[data-action='confirm-call']"
      );


    if (!button) {
      return;
    }


    confirmGroupCall(
      button.dataset.callType
    );

  }
);


/* ---------------------------------------------------------
   CHOOSE FILE ROUTE
   --------------------------------------------------------- */

document.addEventListener(
  "click",
  event => {
    const button = event.target.closest(
      "[data-action='choose-file']"
    );

    if (!button) {
      return;
    }

    modalRoot.innerHTML = "";
    openFilePicker();
  }
);


document.addEventListener(
  "click",
  event => {
    const button = event.target.closest(
      "[data-action='choose-audio-file']"
    );

    if (!button) {
      return;
    }

    modalRoot.innerHTML = "";
    openAudioFilePicker();
  }
);


/* ---------------------------------------------------------
   BOTTOM NAVIGATION
   --------------------------------------------------------- */

function bindNavigation() {

  if (document.__simpoNavigationBound) {
    return;
  }

  document.__simpoNavigationBound = true;

  document.addEventListener("click", event => {

    const button = event.target.closest("[data-nav]");

    if (!button) {
      return;
    }

    event.preventDefault();

    const screenName = button.dataset.nav;

    if (!screenName) {
      return;
    }

    state.screen = screenName;

    state.selectionMode = false;
    state.selectedItems = [];

    saveState();
    render();

  });

}


/* ---------------------------------------------------------
   HEADER SEARCH
   --------------------------------------------------------- */

function bindHeaderSearch() {

  if (document.__simpoSearchBound) {
    return;
  }

  document.__simpoSearchBound = true;

  document.addEventListener("click", event => {

    const button = event.target.closest(
      "[data-action='open-search']"
    );

    if (!button) {
      return;
    }

    event.preventDefault();

    state.screen = "search";

    saveState();
    render();

  });

}


/* ---------------------------------------------------------
   APPLY THEME
   --------------------------------------------------------- */

function applyTheme() {

  const root =
    document.documentElement;


  let theme =
    state.theme || "system";


  if (
    theme === "system"
  ) {

    const dark =
      window.matchMedia &&
      window.matchMedia(
        "(prefers-color-scheme: dark)"
      ).matches;


    root.dataset.theme =
      dark
        ? "dark"
        : "light";

  }

  else {

    root.dataset.theme =
      theme;

  }

}


/* ---------------------------------------------------------
   SYSTEM THEME CHANGE
   --------------------------------------------------------- */

if (
  window.matchMedia
) {

  const media =
    window.matchMedia(
      "(prefers-color-scheme: dark)"
    );


  media.addEventListener?.(
    "change",
    () => {

      if (
        state.theme ===
        "system"
      ) {

        applyTheme();

      }

    }
  );

}


/* ---------------------------------------------------------
   SIMPOCHAT ACCESS — NAME + EMAIL SETUP
   --------------------------------------------------------- */

function renderAccessSetup() {

  modalRoot.innerHTML = `

    <div class="simpo-access-screen">

      <div class="simpo-access-card">

        <div class="simpo-access-logo">
  <img
    src="icons/simpochat-icon-192.png"
    alt="SimpoChat"
  >
</div>

<h1 class="simpo-welcome-heading">
  <span class="simpo-welcome-kicker">Welcome to</span>
  <span class="simpo-welcome-brand">SimpoChat</span>
</h1>

        <p class="simpo-access-subtitle">
          Enter your name and email to continue.
        </p>


        <div
          id="simpoAccessMessage"
          class="simpo-access-message"
          hidden
        ></div>


        <form id="simpoAccessForm">

          <div class="field">

            <label for="simpoAccessName">
              Name
            </label>

            <input
              id="simpoAccessName"
              type="text"
              autocomplete="name"
              placeholder="Your name"
              required
            >

          </div>


          <div class="field">

            <label for="simpoAccessEmail">
              Email
            </label>

            <input
              id="simpoAccessEmail"
              type="email"
              autocomplete="email"
              placeholder="you@example.com"
              required
            >

          </div>


          <button
            class="primary-btn simpo-access-continue"
            type="submit"
          >
            Continue
          </button>

        </form>

      </div>

    </div>

  `;


  const form =
    document.querySelector(
      "#simpoAccessForm"
    );


  if (!form) {
    return;
  }


  form.addEventListener(
  "submit",
  async event => {

    event.preventDefault();

    const name =
      document
        .querySelector("#simpoAccessName")
        ?.value
        .trim();

    const email =
      document
        .querySelector("#simpoAccessEmail")
        ?.value
        .trim()
        .toLowerCase();

    const button =
      form.querySelector(
        ".simpo-access-continue"
      );

    if (!name || !email) {
      return;
    }

    if (button) {
      button.disabled = true;
      button.textContent = "Checking...";
    }

    try {

      const response =
        await fetch(
          SIMPOCHAT_ACCESS_URL,
          {
            method: "POST",

            headers: {
              "Content-Type":
                "application/json"
            },

            body: JSON.stringify({
              name,
              email
            })
          }
        );

      const data =
        await response.json();

      if (
  response.ok &&
  data.allowed === true
) {

  state.currentUser.id =
    data.user?.id || state.currentUser.id;

  state.currentUser.name =
    data.user?.name || name;

  state.currentUser.email =
    data.user?.email || email;

  localStorage.setItem(
    SESSION_TOKEN_KEY,
    data.session_token || ""
  );

  localStorage.setItem(
    "simpochat-session-expires-at-v1",
    data.session_expires_at || ""
  );

  saveState();

        localStorage.setItem(
          PROFILE_SETUP_KEY,
          "1"
        );

        modalRoot.innerHTML = "";

        render();

        return;
      }

            const message =
        data.message ||
        "Access denied.";

      const messageBox =
        document.querySelector(
          "#simpoAccessMessage"
        );

      if (messageBox) {
        messageBox.textContent = message;
        messageBox.hidden = false;
      }

    } catch (error) {

      console.error(
        "SimpoChat access check failed:",
        error
      );

       const messageBox =
        document.querySelector(
          "#simpoAccessMessage"
        );

      if (messageBox) {
        messageBox.textContent =
          "Unable to check access right now. Please try again.";

        messageBox.hidden = false;
      }
       
    } finally {

      if (button) {
        button.disabled = false;
        button.textContent = "Continue";
      }

    }

  }
);

}


/* ---------------------------------------------------------
   STARTUP
   --------------------------------------------------------- */

async function syncJoinedGroupsFromSupabase() {
  const sessionToken = localStorage.getItem(SESSION_TOKEN_KEY);

  const response = await fetch(SIMPOCHAT_ACCESS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(sessionToken
        ? { Authorization: `Bearer ${sessionToken}` }
        : {})
    },
    body: JSON.stringify({
      action: "search_groups",
      query: ""
    })
  });

  const data = await response.json();

  if (!response.ok || data.allowed !== true) {
    throw new Error(data.message || "Unable to load your groups.");
  }

  const remoteGroups = safeArray(data.groups)
    .filter(group => group.join_status === "member")
    .map(group => ({
      id: group.id,
      name: group.name,
      icon:
        group.icon ||
        group.name?.charAt(0)?.toUpperCase() ||
        "G",
      photo: group.photo_url || "",
      hue: randomHue(),
      category: safeArray(group.category),
      members: safeArray(
         state.groups.find(
            existing =>
               String(existing.id) === String(group.id)
         )?.members
      ),
      join_mode: group.join_mode || group.join_policy,
      approval_mode: group.approval_mode || group.join_approval,
      creatorId: group.creator_id,

      // Preserve managed group identification
      isOfficial: group.is_official === true,
      isVerifiedBusiness: group.is_verified_business === true,

      remote: true
    }));

  const remoteIds = new Set(remoteGroups.map(group => group.id));

  const localOnlyGroups = safeArray(state.groups).filter(
    group => !group.remote && !remoteIds.has(group.id)
  );

  state.groups = [
    ...remoteGroups,
    ...localOnlyGroups
  ];

  saveState();

  return remoteGroups.length;
}


function renderBusinessGroupVerification(token) {
  modalRoot.innerHTML = `
    <div class="modal-overlay" style="position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.78);">
      <section class="modal-card" style="width:min(100%,440px);padding:24px;border-radius:20px;">
        <h2 style="margin:0 0 10px;">Verify your business group</h2>
        <p style="margin:0 0 20px;">Enter the same organisation email address that received this SimpoChat invitation.</p>
        <form id="businessGroupVerifyForm">
          <label for="businessGroupVerifyEmail">Organisation email</label>
          <input id="businessGroupVerifyEmail" type="email" autocomplete="email" required style="width:100%;margin:8px 0 16px;">
          <button id="businessGroupVerifySubmit" type="submit" class="primary-button" style="width:100%;">Verify and create group</button>
        </form>
        <p id="businessGroupVerifyMessage" role="status" style="margin:16px 0 0;"></p>
      </section>
    </div>
  `;

  const form = document.getElementById("businessGroupVerifyForm");
  const emailInput = document.getElementById("businessGroupVerifyEmail");
  const submitButton = document.getElementById("businessGroupVerifySubmit");
  const message = document.getElementById("businessGroupVerifyMessage");

  form?.addEventListener("submit", async event => {
    event.preventDefault();

    const email = String(emailInput?.value || "").trim().toLowerCase();
    if (!email) return;

    submitButton.disabled = true;
    submitButton.textContent = "Verifying...";
    message.textContent = "Checking your invitation. Please wait.";

    try {
      const response = await fetch(SIMPOCHAT_ACCESS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SIMPOCHAT_SUPABASE_PUBLISHABLE_KEY
        },
        body: JSON.stringify({
          action: "redeem_verified_business_group_invite",
          token,
          email
        })
      });

      const result = await response.json();

      if (!response.ok || result.allowed !== true || !result.group) {
        throw new Error(result.message || "Unable to verify this invitation.");
      }

      const groupName = result.group.name || "your business group";

      message.textContent =
        "Verified successfully. " + groupName +
        " has been created and your account has been assigned as its manager. Sign in to SimpoChat with this email to manage the group.";

      form.remove();
      history.replaceState({}, document.title, window.location.pathname);

    } catch (error) {
      message.textContent =
        error.message || "Verification failed. Please try again.";

      submitButton.disabled = false;
      submitButton.textContent = "Verify and create group";
    }
  });
}

/* =========================================================
   SIMPOCHAT — OPEN CHAT FROM PHONE NOTIFICATION
   ========================================================= */

let simpoNotificationAppReady = false;
let simpoPendingNotificationTarget = null;
let simpoNotificationOpenVersion = 0;


async function simpoOpenNotificationChat(
  chatType,
  chatId,
  messageId = ""
) {

  if (
    !chatId ||
    !["group", "temporary"].includes(chatType)
  ) {
    return false;
  }

  if (!simpoNotificationAppReady) {

    simpoPendingNotificationTarget = {
      chatType,
      chatId,
      messageId
    };

    return false;
  }

  const requestVersion =
    ++simpoNotificationOpenVersion;

  try {

    if (chatType === "group") {

      const group = state.groups.find(
        item => item.id === chatId
      );

      if (!group) {
        console.warn(
          "Notification group is not available to this account."
        );

        return false;
      }

      state.screen = "group-chat";
      state.selectedGroup = chatId;

      await loadGroupMessages(chatId);

      if (requestVersion !== simpoNotificationOpenVersion) {
        return false;
      }

      render();

      startGroupMessageRefresh(chatId);

    }


    if (chatType === "temporary") {

      await syncTemporaryChatInvites();

      if (requestVersion !== simpoNotificationOpenVersion) {
        return false;
      }

      const chat = safeArray(
        state.temporaryChats
      ).find(item => item.id === chatId);

      if (!chat) {

        console.warn(
          "Notification private conversation was not found."
        );

        return false;
      }

      state.screen = "temporary-chat";
      state.selectedTemporaryChatId = chatId;

      await loadTemporaryChatMessages(chatId);

      if (requestVersion !== simpoNotificationOpenVersion) {
        return false;
      }

      await renderTemporaryChat(chatId, {
        skipLoad: true,
        autoScroll: true
      });

    }


    saveState();

    // Move to the exact message that triggered the notification.
    requestAnimationFrame(() => {

      requestAnimationFrame(() => {

        const messagesBox =
          document.querySelector("#messages");

        if (!messagesBox) return;

        const targetMessage =
          messageId
            ? Array.from(
                messagesBox.querySelectorAll(
                  "[data-message-id]"
                )
              ).find(element =>
                element.dataset.messageId === messageId
              )
            : null;

        if (targetMessage) {

          targetMessage.scrollIntoView({
            behavior: "smooth",
            block: "center"
          });

          targetMessage.style.transition =
            "background-color 0.4s ease";

          targetMessage.style.backgroundColor =
            "rgba(112, 64, 255, 0.18)";

          setTimeout(() => {
            targetMessage.style.backgroundColor = "";
          }, 2500);

        } else {

          messagesBox.scrollTop =
            messagesBox.scrollHeight;

        }

      });

    });

    return true;

  } catch (error) {

    console.error(
      "Unable to open notification conversation:",
      error
    );

    return false;

  }

}


// Receive notification taps while SimpoChat is already open.
if ("serviceWorker" in navigator) {

  navigator.serviceWorker.addEventListener(
    "message",
    event => {

      const data = event.data || {};

      if (
        data.type !==
        "simpochat-open-notification-chat"
      ) {
        return;
      }

      void simpoOpenNotificationChat(
        data.chatType,
        data.chatId,
        data.messageId || ""
      );

    }
  );

}

async function startSimpoChat() {

  const businessVerificationToken =
    new URLSearchParams(window.location.search).get("business_verify");

  if (businessVerificationToken) {
    renderBusinessGroupVerification(businessVerificationToken);
    return;
  }


  cleanupExpired();

  applyTheme();

  bindNavigation();

  bindHeaderSearch();


  const profileSetupComplete =
    localStorage.getItem(
      PROFILE_SETUP_KEY
    ) === "1";


  const storedName =
    state.currentUser?.name
      ?.trim();

  const storedEmail =
    state.currentUser?.email
      ?.trim()
      .toLowerCase();


  if (
    !profileSetupComplete ||
    !storedName ||
    !storedEmail
  ) {

    localStorage.removeItem(
      PROFILE_SETUP_KEY
    );

    renderAccessSetup();

    return;

  }


  const name =
    state.currentUser?.name
      ?.trim();

  const email =
    state.currentUser?.email
      ?.trim()
      .toLowerCase();


  if (!name || !email) {

    localStorage.removeItem(
      PROFILE_SETUP_KEY
    );

    renderAccessSetup();

    return;

  }


  try {

const sessionToken =
  localStorage.getItem(
    SESSION_TOKEN_KEY
  );

const response =
  await fetch(
    SIMPOCHAT_ACCESS_URL,
    {
      method: "POST",

      headers: {
        "Content-Type":
          "application/json",

        ...(sessionToken
          ? {
              "Authorization":
                `Bearer ${sessionToken}`
            }
          : {})
      },

      body: JSON.stringify({
        name,
        email
      })
    }
  );


    const data =
      await response.json();


  if (
  response.ok &&
  data.allowed === true
) {

  state.currentUser.id =
    data.user?.id || state.currentUser.id;

  state.currentUser.name =
    data.user?.name || name;

  state.currentUser.email =
    data.user?.email || email;

  if (data.session_token) {
    localStorage.setItem(
      SESSION_TOKEN_KEY,
      data.session_token
    );
  }

  if (data.session_expires_at) {
    localStorage.setItem(
      "simpochat-session-expires-at-v1",
      data.session_expires_at
    );
  }

  saveState();
     
  // Restore saved and interrupted background posts.
  void simpoLoadPendingPostQueue();
  
  try {
    await syncJoinedGroupsFromSupabase();
  } catch (groupError) {
    console.error(
      "SimpoChat joined-groups sync failed:",
      groupError
    );
  }

  saveState();
     
  // The account and joined groups are now ready.
  simpoNotificationAppReady = true;

  // Read notification destination when the app opens from closed.
  const notificationParams =
    new URLSearchParams(window.location.search);

  const notificationChatType =
    notificationParams.get("simpochatChatType");

  const notificationChatId =
    notificationParams.get("simpochatChatId");

  const notificationMessageId =
    notificationParams.get("simpochatMessageId") || "";

  // Remove only notification parameters from the address.
  if (notificationChatType && notificationChatId) {

    const cleanUrl = new URL(window.location.href);

    cleanUrl.searchParams.delete("simpochatChatType");
    cleanUrl.searchParams.delete("simpochatChatId");
    cleanUrl.searchParams.delete("simpochatMessageId");

    history.replaceState(
      {},
      document.title,
      cleanUrl.pathname +
        cleanUrl.search +
        cleanUrl.hash
    );

    simpoPendingNotificationTarget = {
      chatType: notificationChatType,
      chatId: notificationChatId,
      messageId: notificationMessageId
    };

  }

  // Open the notification destination before normal startup routing.
  if (simpoPendingNotificationTarget) {

    const target = simpoPendingNotificationTarget;

    simpoPendingNotificationTarget = null;

    const notificationOpened =
      await simpoOpenNotificationChat(
        target.chatType,
        target.chatId,
        target.messageId
      );

    if (notificationOpened) {
      return;
    }

  }

  // Process a group invitation after account setup and login.
  const invitationParams =
    new URLSearchParams(window.location.search);

  const invitedGroupId =
    invitationParams.get("joinGroup");

  if (invitedGroupId) {

    // Remove only the invitation parameter.
    const cleanUrl =
      new URL(window.location.href);

    cleanUrl.searchParams.delete("joinGroup");

    history.replaceState(
      {},
      document.title,
      cleanUrl.pathname +
        cleanUrl.search +
        cleanUrl.hash
    );

    // Show the Discover screen while the join is processed.
    state.screen = "search";
    state.searchQuery = "";

    saveState();
    render();

    // Reuse the existing Supabase group-joining process.
    await requestToJoinGroup(invitedGroupId);

    return;

  }

  if (
    state.screen === "group-chat" &&
    state.selectedGroup &&
    state.groups.some(
      group => group.id === state.selectedGroup
    )
  ) {
    await loadGroupMessages(state.selectedGroup);
    render();
    startGroupMessageRefresh(state.selectedGroup);
  } else {
    if (
      state.screen === "group-chat" &&
      !state.groups.some(
        group => group.id === state.selectedGroup
      )
    ) {
      state.screen = "home";
      state.selectedGroup = null;
    }

    render();
  }

  return;

}


localStorage.removeItem(
  PROFILE_SETUP_KEY
);

localStorage.removeItem(
  SESSION_TOKEN_KEY
);

localStorage.removeItem(
  "simpochat-session-expires-at-v1"
);

modalRoot.innerHTML = "";

renderAccessSetup();

    const messageBox =
      document.querySelector(
        "#simpoAccessMessage"
      );

    if (messageBox) {
      messageBox.textContent =
        data.message ||
        "Access denied.";

      messageBox.hidden = false;
    }

    return;


} catch (error) {

  console.error(
    "SimpoChat startup access check failed:",
    error
  );

  /*
   * A failed network check is not a logout.
   * Keep the saved profile and session token.
   * Open the locally saved app instead.
   */

  modalRoot.innerHTML = "";

  render();

  // Show a temporary connection notice.
  const oldNotice = document.getElementById(
    "simpoStartupOfflineNotice"
  );

  if (oldNotice) {
    oldNotice.remove();
  }

  const notice = document.createElement("div");

  notice.id = "simpoStartupOfflineNotice";

  notice.textContent =
    "Can't connect to SimpoChat right now. Your saved profile and session are kept on this device.";

  notice.style.cssText = `
    position: fixed;
    left: 16px;
    right: 16px;
    top: max(12px, env(safe-area-inset-top));
    z-index: 999999;
    padding: 14px 16px;
    border-radius: 16px;
    background: var(--surface-strong, #fff);
    color: var(--text, #111);
    border: 1px solid var(--line, #ddd);
    box-shadow: var(--shadow, 0 8px 30px rgba(0,0,0,.2));
    font: 600 13px/1.5 system-ui, sans-serif;
    text-align: center;
  `;

  document.body.appendChild(notice);

  window.addEventListener(
    "online",
    () => notice.remove(),
    { once: true }
  );

  }

}


/* ---------------------------------------------------------
   START
   --------------------------------------------------------- */

if (
  document.readyState ===
  "loading"
) {

  document.addEventListener(
    "DOMContentLoaded",
    startSimpoChat,
    {
      once: true
    }
  );

}

else {

  startSimpoChat();

}


/* =========================================================
   SIMPOCHAT — HOME MAIN MENU
   ========================================================= */

function openMainMenu() {

  const isAdminPage =
    state.screen === "admin-dashboard" ||
    state.screen === "admin-reports" ||
    state.screen.startsWith("admin-");

  if (isAdminPage) {
    openAdminMenu();
    return;
  }

  modalRoot.innerHTML = `

    <div
      class="modal-backdrop"
      data-close
    >

      <div
        class="modal home-menu-modal"
        data-stop-close
      >

        <div class="modal-head">

          <div class="modal-title">
            SimpoChat
          </div>

          <button
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>

        </div>

        <div class="menu-list">

          <button class="menu-item"
            data-action="new-group">
            <div class="menu-icon">+</div>
            <div>
              <strong>New group</strong>
              <span>Create a new group</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="starred">
            <div class="menu-icon">☆</div>
            <div>
              <strong>Starred</strong>
              <span>Favourite groups</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="read-all">
            <div class="menu-icon">✓</div>
            <div>
              <strong>Read all</strong>
              <span>Mark all unseen messages as read</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="settings">
            <div class="menu-icon">⚙</div>
            <div>
              <strong>Settings</strong>
              <span>Profile and appearance</span>
            </div>
          </button>

        </div>

      </div>

    </div>

  `;
}


/* =========================================
   SIMPOCHAT ADMIN — INDEPENDENT MENU
========================================= */

function openAdminMenu() {

  modalRoot.innerHTML = `

    <div class="modal-backdrop admin-menu-backdrop"
      data-close>

      <div class="modal admin-menu-modal"
        data-stop-close>

        <div class="modal-head">

          <div class="modal-title">
            Administration
          </div>

          <button
            class="close-btn"
            data-close
            aria-label="Close"
          >
            ×
          </button>

        </div>

        <div class="menu-list">

          <button class="menu-item"
            data-action="admin-section"
            data-section="dashboard">
            <div class="menu-icon">📊</div>
            <div>
              <strong>Dashboard</strong>
              <span>Platform overview and statistics</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="users">
            <div class="menu-icon">👥</div>
            <div>
              <strong>Users</strong>
              <span>Profiles, access and user management</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="groups">
            <div class="menu-icon">💬</div>
            <div>
              <strong>Groups</strong>
              <span>Manage all SimpoChat groups</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="reports">
            <div class="menu-icon">🚩</div>
            <div>
              <strong>Reports</strong>
              <span>Review complaints and reported content</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="administrators">
            <div class="menu-icon">🛡️</div>
            <div>
              <strong>Administrators</strong>
              <span>Admin accounts and permissions</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="activity">
            <div class="menu-icon">📋</div>
            <div>
              <strong>Activity Logs</strong>
              <span>Administrative records</span>
            </div>
          </button>

          <button class="menu-item"
            data-action="admin-section"
            data-section="settings">
            <div class="menu-icon">⚙️</div>
            <div>
              <strong>Settings</strong>
              <span>Platform administration settings</span>
            </div>
          </button>

        </div>

      </div>

    </div>

  `;

  if (
    window.SIMPOCHAT_ADMIN?.role !== "super_admin"
  ) {
    modalRoot
      .querySelector(
        '[data-section="settings"]'
      )
      ?.remove();
  }
}


/* =========================================================
   READ ALL UNSEEN MESSAGES
   ========================================================= */

async function markAllAsRead() {

  const groupIds = new Set([
    ...Object.keys(state.unseen || {}),
    ...safeArray(state.groups)
      .map(group => group.id)
      .filter(Boolean)
  ]);

  // Save the read status on Supabase for every group.
  await Promise.all(
    [...groupIds].map(groupId =>
      markGroupAsRead(groupId)
    )
  );

  state.unseen = state.unseen || {};

  Object.keys(state.unseen).forEach(groupId => {
    state.unseen[groupId] = 0;
  });

  safeArray(state.groups).forEach(group => {
    group.unseen = 0;
    group.unseenCount = 0;
  });

  saveState();

  modalRoot.innerHTML = "";

  await refreshUnreadCounts(true);

  render();
}


/* =========================================================
   READ-ALL ACTION
   ========================================================= */

document.addEventListener(
  "click",
  event => {

    const button =
      event.target.closest(
        "[data-action='read-all']"
      );


    if (!button) {
      return;
    }


    markAllAsRead();

  }
);


/* =========================================================
   TEMPORARY CHAT — SWIPE CONTROLLER
   ========================================================= */

function scrollTemporaryChatTo(tab) {

  const swipe =
    document.querySelector(
      "#temporaryChatSwipe"
    );

  if (!swipe) {
    return;
  }

  const index =
    tab === "invites"
      ? 1
      : 0;

  swipe.scrollTo({
    left:
      index *
      swipe.clientWidth,
    behavior: "smooth"
  });

  updateTemporaryChatTabs(
    tab
  );
}


/* ---------------------------------------------------------
   UPDATE ACTIVE TAB
   --------------------------------------------------------- */

function updateTemporaryChatTabs(
  activeTab
) {

  document
    .querySelectorAll(
      ".temporary-chat-tab"
    )
    .forEach(button => {

      const isActive =
        (
          activeTab ===
          "messages" &&
          button.dataset.action ===
            "temporary-chat-messages"
        ) ||
        (
          activeTab ===
          "invites" &&
          button.dataset.action ===
            "temporary-chat-invites"
        );

      button.classList.toggle(
        "active",
        isActive
      );

    });
}


/* ---------------------------------------------------------
   WATCH HORIZONTAL SWIPING
   --------------------------------------------------------- */

function bindTemporaryChatSwipe() {

  const swipe =
    document.querySelector(
      "#temporaryChatSwipe"
    );

  if (!swipe) {
    return;
  }

  let ticking = false;

  swipe.addEventListener(
    "scroll",
    () => {

      if (ticking) {
        return;
      }

      ticking = true;

      requestAnimationFrame(() => {

        const width =
          swipe.clientWidth;

        if (!width) {
          ticking = false;
          return;
        }

        const index =
          Math.round(
            swipe.scrollLeft /
              width
          );

        const tab =
          index === 1
            ? "invites"
            : "messages";

        if (
          state.temporaryChatTab !==
          tab
        ) {

          state.temporaryChatTab =
            tab;

          updateTemporaryChatTabs(
            tab
          );

          saveState();
        }

        ticking = false;

      });

    },
    {
      passive: true
    }
  );

  const initialTab =
    state.temporaryChatTab ===
    "invites"
      ? "invites"
      : "messages";

  requestAnimationFrame(() => {

    swipe.scrollLeft =
      initialTab === "invites"
        ? swipe.clientWidth
        : 0;

    updateTemporaryChatTabs(
      initialTab
    );

  });
}

/* =========================================================
   SIMPOCHAT — CUSTOM VOICE MESSAGE PLAYER
   ========================================================= */

function formatAudioTime(seconds) {
  const value = Number(seconds);

  if (!Number.isFinite(value) || value < 0) {
    return "0:00";
  }

  const total = Math.floor(value);
  const minutes = Math.floor(total / 60);
  const remainingSeconds = total % 60;

  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}


/* Set up each voice player's progress ring */

function updateSimpoAudioPlayer(player) {
  if (!player) return;

  const audio = player.querySelector(".simpo-audio-element");

  if (!audio) return;

  const elapsed = player.querySelector("[data-audio-elapsed]");
  const durationLabel = player.querySelector("[data-audio-duration]");
  const progress = player.querySelector("[data-audio-progress]");
  const playIcon = player.querySelector("[data-audio-play-icon]");
  const playButton = player.querySelector("[data-audio-play]");

  const duration = Number.isFinite(audio.duration)
    ? audio.duration
    : Number(durationLabel?.textContent?.split(":")[0] || 0) * 60
      + Number(durationLabel?.textContent?.split(":")[1] || 0);

  const current = Number.isFinite(audio.currentTime)
    ? audio.currentTime
    : 0;

  if (elapsed) {
    elapsed.textContent = formatAudioTime(current);
  }

  if (durationLabel && Number.isFinite(audio.duration) && audio.duration > 0) {
    durationLabel.textContent = formatAudioTime(audio.duration);
  }

  if (progress) {
    const circumference = 2 * Math.PI * 45;
    const ratio = duration > 0
      ? Math.min(current / duration, 1)
      : 0;

    progress.style.strokeDasharray = String(circumference);
    progress.style.strokeDashoffset = String(
      circumference * (1 - ratio)
    );
  }

  if (playIcon) {
    playIcon.textContent = audio.paused ? "▶" : "Ⅱ";
  }

  if (playButton) {
    playButton.setAttribute(
      "aria-label",
      audio.paused ? "Play voice message" : "Pause voice message"
    );
  }
}


/* Play, pause, and mute controls */

document.addEventListener("click", async event => {
  const playButton = event.target.closest("[data-audio-play]");
  const muteButton = event.target.closest("[data-audio-mute]");

  if (playButton) {
    event.preventDefault();
    event.stopPropagation();

    const player = playButton.closest("[data-audio-player]");
    const audio = player?.querySelector(".simpo-audio-element");

    if (!audio) return;

    try {
      if (audio.paused) {
        // Pause other voice messages before playing this one.
        document.querySelectorAll(".simpo-audio-element").forEach(otherAudio => {
          if (otherAudio !== audio) {
            otherAudio.pause();
            updateSimpoAudioPlayer(
              otherAudio.closest("[data-audio-player]")
            );
          }
        });

        if (audio.ended) {
          audio.currentTime = 0;
        }

        await audio.play();
      } else {
        audio.pause();
      }

      updateSimpoAudioPlayer(player);
    } catch (error) {
      console.error("SimpoChat audio playback failed:", error);
      alert("This voice message could not play. Please check your connection and try again.");
    }

    return;
  }

  if (muteButton) {
    event.preventDefault();
    event.stopPropagation();

    const player = muteButton.closest("[data-audio-player]");
    const audio = player?.querySelector(".simpo-audio-element");

    if (!audio) return;

    audio.muted = !audio.muted;

    muteButton.textContent = audio.muted ? "Unmute" : "Mute";
    muteButton.setAttribute(
      "aria-label",
      audio.muted ? "Unmute audio" : "Mute audio"
    );
  }
});


/* Keep time and progress updated during playback */

document.addEventListener("loadedmetadata", event => {
  const audio = event.target;

  if (!audio.matches(".simpo-audio-element")) return;

  updateSimpoAudioPlayer(
    audio.closest("[data-audio-player]")
  );
}, true);


document.addEventListener("timeupdate", event => {
  const audio = event.target;

  if (!audio.matches(".simpo-audio-element")) return;

  updateSimpoAudioPlayer(
    audio.closest("[data-audio-player]")
  );
}, true);


document.addEventListener("play", event => {
  const audio = event.target;

  if (!audio.matches(".simpo-audio-element")) return;

  updateSimpoAudioPlayer(
    audio.closest("[data-audio-player]")
  );
}, true);


document.addEventListener("pause", event => {
  const audio = event.target;

  if (!audio.matches(".simpo-audio-element")) return;

  updateSimpoAudioPlayer(
    audio.closest("[data-audio-player]")
  );
}, true);


document.addEventListener("ended", event => {
  const audio = event.target;

  if (!audio.matches(".simpo-audio-element")) return;

  updateSimpoAudioPlayer(
    audio.closest("[data-audio-player]")
  );
}, true);


/* Handle unavailable or failed audio */

document.addEventListener("error", event => {
  const audio = event.target;

  if (!audio.matches?.(".simpo-audio-element")) return;

  console.error("SimpoChat voice message failed to load:", audio.error);
}, true);


/* Initialize players whenever the chat is rendered */

function initializeSimpoAudioPlayers() {
  document.querySelectorAll("[data-audio-player]").forEach(player => {
    const audio = player.querySelector(".simpo-audio-element");

    if (!audio) return;

    updateSimpoAudioPlayer(player);
  });
}

document.addEventListener("DOMContentLoaded", initializeSimpoAudioPlayers);


/* SIMPOCHAT — REFRESH MESSAGES ON APP RETURN */

let simpoReturnRefreshRunning = false;

async function simpoRefreshOpenGroupOnReturn() {
  if (simpoReturnRefreshRunning) return;
  if (document.visibilityState === "hidden") return;
  if (state.screen !== "group-chat") return;

  const groupId = state.selectedGroup;
  if (!groupId) return;

  simpoReturnRefreshRunning = true;

  try {
    await loadGroupMessages(groupId);

    // Do not replace another screen or another group
    // if the user navigated away during the request.
    if (
      state.screen === "group-chat" &&
      state.selectedGroup === groupId
    ) {
      renderGroupChat({ autoScroll: false });
    }
  } catch (error) {
    console.error(
      "SimpoChat return refresh failed:",
      error
    );
  } finally {
    simpoReturnRefreshRunning = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    simpoRefreshOpenGroupOnReturn();
    refreshUnreadCounts(true);
  }
});

window.addEventListener("focus", () => {
  simpoRefreshOpenGroupOnReturn();
  refreshUnreadCounts(true);
});

window.addEventListener("pageshow", () => {
  simpoRefreshOpenGroupOnReturn();
  refreshUnreadCounts(true);
});


/* =========================================================
   SIMPOCHAT — INCOMING CALL RINGTONE
   STEP 4: AUDIO ENGINE
   ========================================================= */

let simpoCallAudioContext = null;
let simpoCallRingOscillator = null;
let simpoCallRingGain = null;
let simpoCallRingTimer = null;

function unlockSimpoCallAudio() {
  const AudioContextClass =
    window.AudioContext || window.webkitAudioContext;

  if (!AudioContextClass) return;

  if (!simpoCallAudioContext) {
    simpoCallAudioContext = new AudioContextClass();
  }

  if (simpoCallAudioContext.state === "suspended") {
    simpoCallAudioContext.resume().catch(error => {
      console.warn("Call audio unavailable:", error);
    });
  }
}

document.addEventListener(
  "pointerdown",
  unlockSimpoCallAudio,
  { once: true, passive: true }
);

document.addEventListener(
  "keydown",
  unlockSimpoCallAudio,
  { once: true }
);

function playSimpoCallRingBurst() {
  if (
    !simpoCallAudioContext ||
    !simpoCallRingGain ||
    simpoCallAudioContext.state !== "running"
  ) return;

  const now = simpoCallAudioContext.currentTime;
  const gain = simpoCallRingGain.gain;

  gain.cancelScheduledValues(now);
  gain.setValueAtTime(0, now);
  gain.setValueAtTime(0.14, now + 0.02);
  gain.setValueAtTime(0, now + 0.30);
  gain.setValueAtTime(0.14, now + 0.55);
  gain.setValueAtTime(0, now + 0.85);
}

function startSimpoCallRingtone() {
  if (simpoCallRingTimer) return;

  unlockSimpoCallAudio();

  if (!simpoCallAudioContext) return;

  simpoCallAudioContext.resume().then(() => {
    if (simpoCallRingTimer) return;

    simpoCallRingOscillator =
      simpoCallAudioContext.createOscillator();

    simpoCallRingGain =
      simpoCallAudioContext.createGain();

    simpoCallRingOscillator.type = "sine";
    simpoCallRingOscillator.frequency.value = 740;

    simpoCallRingGain.gain.value = 0;

    simpoCallRingOscillator.connect(simpoCallRingGain);
    simpoCallRingGain.connect(
      simpoCallAudioContext.destination
    );

    simpoCallRingOscillator.start();

    playSimpoCallRingBurst();

    simpoCallRingTimer = setInterval(() => {
      playSimpoCallRingBurst();
    }, 1900);

  }).catch(error => {
    console.warn("SimpoChat ringtone could not start:", error);
  });
}

function stopSimpoCallRingtone() {
  if (simpoCallRingTimer) {
    clearInterval(simpoCallRingTimer);
    simpoCallRingTimer = null;
  }

  if (simpoCallRingOscillator) {
    try {
      simpoCallRingOscillator.stop();
      simpoCallRingOscillator.disconnect();
    } catch (error) {
      console.warn("Ringtone cleanup:", error);
    }

    simpoCallRingOscillator = null;
  }

  if (simpoCallRingGain) {
    simpoCallRingGain.disconnect();
    simpoCallRingGain = null;
  }
}


/* =========================================================
   SIMPOCHAT — INCOMING CALL SCREEN
   STEP 2A: ACCEPT AND DECLINE
   ========================================================= */

let activeIncomingCall = null;
let incomingCallActionRunning = false;

function showIncomingCallPrompt(call) {
  if (!call || activeCallContext || incomingCallActionRunning) return;

  activeIncomingCall = call;
   
  startSimpoCallRingtone();

  const groupName = call.group?.name || "SimpoChat Group";
  const callerName = call.host?.name || "A group member";
  const callType = call.call_type === "video" ? "Video call" : "Voice call";

  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">

        <div class="modal-head">
          <div class="modal-title">Incoming ${esc(callType.toLowerCase())}</div>
        </div>

        <div style="text-align:center;padding:20px 8px;">
          <div style="font-size:48px;margin-bottom:14px;">📞</div>

          <h2 style="margin:0 0 8px;">
            ${esc(groupName)}
          </h2>

          <p style="margin:0;color:var(--muted);">
            ${esc(callerName)} is inviting you to a ${esc(callType.toLowerCase())}.
          </p>
        </div>

        <div style="display:flex;justify-content:center;gap:16px;margin-top:18px;">
        
        <button type="button"
        data-incoming-call-action="decline"
        aria-label="Decline call" title="Decline call"
        style="width:100px;height:82px;border:0;border-radius:18px;background:#d93636;color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
        <svg viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M4 15.5c4.8-4.1 11.2-4.1 16 0"/>
        <path d="m4 15.5 2 3m14-3-2 3"/>
        </svg>
        <small style="font-size:10px;">Decline</small>
        </button>
        
        <button type="button"
        data-incoming-call-action="accept"
        aria-label="Accept call" title="Accept call"
        style="width:100px;height:82px;border:0;border-radius:18px;background:#249b58;color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
        <svg viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M4 15.5c4.8-4.1 11.2-4.1 16 0"/>
        <path d="m4 15.5 2 3m14-3-2 3"/>
        </svg>
        <small style="font-size:10px;">Accept</small>
        </button>
        
        </div>

      </div>
    </div>
  `;
}


/* =========================================================
   SIMPOCHAT — STYLED CALL NOTICES
   STEP 3: ACCEPT AND DECLINE FIX
   ========================================================= */

function showSimpoCallNotice(message, onClose) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-head">
          <div class="modal-title">SimpoChat</div>
        </div>

        <div style="padding:22px 8px;text-align:center;">
          <div style="font-size:38px;margin-bottom:12px;">📞</div>
          <p style="color:var(--text);line-height:1.5;">
            ${esc(message)}
          </p>
        </div>

        <button type="button"
        data-call-notice-dismiss
        aria-label="Close notice"
        title="Close notice"
        style="width:100%;height:72px;border:0;border-radius:16px;background:var(--accent);color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m5 12 4 4L19 6"/>
        </svg>
        <small style="font-size:10px;">Okay</small>
        </button>

      </div>
    </div>
  `;

  modalRoot.querySelector(
    "[data-call-notice-dismiss]"
  )?.addEventListener("click", () => {
    modalRoot.innerHTML = "";

    if (typeof onClose === "function") {
      onClose();
    }
  }, { once: true });
}


/* Handle incoming-call Accept and Decline */

document.addEventListener("click", async event => {
  const button = event.target.closest(
    "[data-incoming-call-action]"
  );

  if (!button) return;

  event.preventDefault();
  event.stopPropagation();

  if (!activeIncomingCall || incomingCallActionRunning) return;

  incomingCallActionRunning = true;
  button.disabled = true;

  const action = button.dataset.incomingCallAction;
  const call = activeIncomingCall;

  stopSimpoCallRingtone();

  try {
    if (action === "decline") {
      button.textContent = "Declining...";

      await callServiceRequest({
        action: "decline_call",
        call_id: call.id
      });

      activeIncomingCall = null;
      modalRoot.innerHTML = "";

      return;
    }

    if (action === "accept") {
      button.textContent = "Connecting...";

      const joinData = await callServiceRequest({
        action: "join_call",
        call_id: call.id
      });

      activeCallContext = {
        id: call.id,
        group: call.group || {
          name: "SimpoChat Group"
        },
        type: call.call_type === "video"
          ? "video"
          : "voice",
        isHost: false
      };

      activeIncomingCall = null;
      modalRoot.innerHTML = "";

      renderLiveKitCallScreen();

      await connectLiveKitCall(joinData);

      return;
    }

  } catch (error) {
    console.error(
      "SimpoChat call action failed:",
      error
    );

    activeCallContext = null;
    activeIncomingCall = call;

    // Release the action lock before reopening.
    incomingCallActionRunning = false;

    showSimpoCallNotice(
      error.message ||
      "Unable to respond to this call. Please try again.",
      () => {
        showIncomingCallPrompt(call);
      }
    );

  } finally {
    incomingCallActionRunning = false;
  }
});

/* =========================================================
   SIMPOCHAT — ACTIVE CALL RECOVERY
   ========================================================= */

function showActiveCallRecoveryPrompt(call) {
  if (!call || activeCallContext || incomingCallActionRunning) return;

  const groupName = call.group?.name || "SimpoChat Group";
  const callType = call.call_type === "video" ? "Video call" : "Voice call";

  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-head">
          <div class="modal-title">You're still in a call</div>
        </div>

        <div style="text-align:center;padding:20px 8px;">
          <div style="font-size:48px;margin-bottom:14px;">📞</div>

          <h2>${esc(groupName)}</h2>

          <p style="color:var(--muted);">
            Your previous ${esc(callType.toLowerCase())} session
            is still active. You can rejoin or leave it.
          </p>
        </div>

        <div style="display:flex;justify-content:center;gap:16px;margin-top:18px;">
        
        <button type="button"
        data-active-call-action="${call.host_user_id === state.currentUser.id ? "end" : "leave"}"
        aria-label="${call.host_user_id === state.currentUser.id ? "End call for everyone" : "Leave call"}"
        title="${call.host_user_id === state.currentUser.id ? "End call for everyone" : "Leave call"}"
        style="width:120px;height:86px;border:0;border-radius:18px;background:#d93636;color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
        <svg viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M4 15.5c4.8-4.1 11.2-4.1 16 0"/>
        <path d="m4 15.5 2 3m14-3-2 3"/>
        </svg>
        <small style="font-size:10px;">${call.host_user_id === state.currentUser.id ? "End for all" : "Leave"}</small>
        </button>
        
        <button type="button"
        data-active-call-action="rejoin"
        aria-label="Rejoin call"
        title="Rejoin call"
        style="width:120px;height:86px;border:0;border-radius:18px;background:var(--accent);color:white;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
        <svg viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 7v5h-5"/>
        <path d="M20 12a8 8 0 1 1-2.3-5.7L20 9"/>
        </svg>
        <small style="font-size:10px;">Rejoin</small>
        </button>
        
        </div>

      </div>
    </div>
  `;
}


/* Handle recovery actions */

document.addEventListener("click", async event => {
  const button = event.target.closest(
    "[data-active-call-action]"
  );

  if (!button) return;

  event.preventDefault();
  event.stopPropagation();

  if (incomingCallActionRunning) return;

  incomingCallActionRunning = true;
  button.disabled = true;

  const action = button.dataset.activeCallAction;

  try {

    const result = await callServiceRequest({
      action: "get_my_active_call"
    });

    const call = result.active_call;

    if (!call) {
      modalRoot.innerHTML = "";
      return;
    }

    /* HOST ENDS EVERYONE'S CALL */

    if (action === "end") {

      if (call.host_user_id !== state.currentUser.id) {
        throw new Error("Only the host can end this call.");
      }

      button.textContent = "Ending call...";

      await callServiceRequest({
        action: "end_call",
        call_id: call.id
      });

      modalRoot.innerHTML = "";
      activeIncomingCall = null;

      return;
    }

    /* MEMBER LEAVES ONLY THEIR OWN CALL */

    if (action === "leave") {

      button.textContent = "Leaving...";

      await callServiceRequest({
        action: "leave_call",
        call_id: call.id
      });

      modalRoot.innerHTML = "";
      activeIncomingCall = null;

      return;
    }

    /* REJOIN EXISTING CALL */

    if (action === "rejoin") {

      button.textContent = "Connecting...";

      const joinData = await callServiceRequest({
        action: "join_call",
        call_id: call.id
      });

      activeCallContext = {
        id: call.id,

        group: call.group || {
          name: "SimpoChat Group"
        },

        type: call.call_type === "video"
          ? "video"
          : "voice",

        isHost:
          call.host_user_id === state.currentUser.id
      };

      modalRoot.innerHTML = "";

      renderLiveKitCallScreen();

      await connectLiveKitCall(joinData);
    }

  } catch (error) {

    console.error(
      "Active call recovery failed:",
      error
    );

    activeCallContext = null;
    modalRoot.innerHTML = "";

    showSimpoCallNotice(
      error.message ||
      "Unable to recover this call. Please try again."
    );

  } finally {
    incomingCallActionRunning = false;
  }
});


/* =========================================================
   SIMPOCHAT — INCOMING CALL CHECKER
   ========================================================= */

let incomingCallCheckRunning = false;

async function checkForIncomingCalls() {

  if (
    incomingCallCheckRunning ||
    document.visibilityState !== "visible" ||
    activeCallContext ||
    incomingCallActionRunning ||
    !localStorage.getItem(SESSION_TOKEN_KEY)
  ) {
    return;
  }

  incomingCallCheckRunning = true;

  try {

    /*
     * FIRST: Check whether this user already
     * belongs to an active call.
     */

    const activeResult = await callServiceRequest({
      action: "get_my_active_call"
    });

    if (activeResult.active_call) {

      if (
        !activeCallContext &&
        !activeIncomingCall &&
        modalRoot.children.length === 0
      ) {
        showActiveCallRecoveryPrompt(
          activeResult.active_call
        );
      }

      return;
    }


    /*
     * SECOND: Check incoming invitations.
     */

    const result = await callServiceRequest({
      action: "list_incoming_calls"
    });

    const calls = safeArray(result.calls);

    const availableCalls = calls.filter(call =>
      call &&
      call.id &&
      ["ringing", "active"].includes(call.status)
    );


    if (activeIncomingCall) {

      const stillInvited = availableCalls.some(
        call => call.id === activeIncomingCall.id
      );

      if (!stillInvited) {

        const promptStillVisible = modalRoot.querySelector(
          "[data-incoming-call-action]"
        );

        stopSimpoCallRingtone();

        activeIncomingCall = null;

        if (promptStillVisible) {
          modalRoot.innerHTML = "";
        }
      }
    }

    if (!availableCalls.length) return;
    if (activeIncomingCall) return;

    if (modalRoot.children.length > 0) return;

    availableCalls.sort((a, b) =>
      new Date(b.invited_at || b.created_at || 0) -
      new Date(a.invited_at || a.created_at || 0)
    );

    showIncomingCallPrompt(availableCalls[0]);

  } catch (error) {

    console.warn(
      "Incoming call check failed:",
      error.message
    );

  } finally {
    incomingCallCheckRunning = false;
  }
}


/* Check every 3 seconds */

setInterval(() => {
  checkForIncomingCalls();
}, 3000);


/* Check when the user returns */

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    checkForIncomingCalls();
  }
});

window.addEventListener("focus", () => {
  checkForIncomingCalls();
});

window.addEventListener("pageshow", () => {
  checkForIncomingCalls();
});


/* =========================================================
   SIMPOCHAT — LIVEKIT CALL CONTROLS
   STEP 6: MUTE, CAMERA AND END CALL
   ========================================================= */

async function endLiveKitCall() {

  if (isLeavingLiveKitCall) return;

  stopSimpoCallRingtone();

  isLeavingLiveKitCall = true;

  const callId = activeCallContext?.id;

  const isHost = activeCallContext?.isHost === true;

  let serverError = null;

  try {

    if (callId) {

      await callServiceRequest({
        action: isHost
          ? "end_call"
          : "leave_call",

        call_id: callId
      });

    }

  } catch (error) {

    serverError = error;

    console.error(
      "Leaving call failed:",
      error
    );

  }


  /* Disconnect this device */

  if (activeLiveKitRoom) {

    try {
      await activeLiveKitRoom.disconnect();

    } catch (error) {

      console.error(
        "LiveKit disconnect failed:",
        error
      );

    }
  }

  activeLiveKitRoom = null;


  /* Clear local call record */

  if (callId) {

    state.activeCalls = safeArray(
      state.activeCalls
    ).filter(call => call.id !== callId);

    saveState();

  }


  activeCallContext = null;

  document.body.classList.remove(
    "simpo-call-active"
  );

  modalRoot.innerHTML = "";

  isLeavingLiveKitCall = false;

  render();


  if (serverError) {

    showSimpoCallNotice(
      "You left the call on this device, but the server could not confirm your departure. Please check your connection."
    );

  }

}

/* Handle LiveKit call buttons */

document.addEventListener("click", async event => {
  const button = event.target.closest("[data-call-control]");

  if (!button) return;

  event.preventDefault();
  event.stopPropagation();

  if (!activeLiveKitRoom || !activeCallContext) {
showSimpoCallNotice(
  "The call is not connected yet."
);
    return;
  }

  if (isLeavingLiveKitCall) return;

  const control = button.dataset.callControl;
  const participant = activeLiveKitRoom.localParticipant;

  button.disabled = true;

  try {
    if (control === "mute") {
      const currentlyEnabled = participant.isMicrophoneEnabled;

      await participant.setMicrophoneEnabled(
        !currentlyEnabled
      );

      button.textContent = currentlyEnabled
        ? "Unmute"
        : "Mute";

    } else if (control === "camera") {
      if (activeCallContext.type !== "video") return;

      const currentlyEnabled = participant.isCameraEnabled;

      await participant.setCameraEnabled(
        !currentlyEnabled
      );

      button.textContent = currentlyEnabled
        ? "Turn camera on"
        : "Turn camera off";

    } else if (control === "hangup") {
      button.textContent = "Leaving...";

      await endLiveKitCall();
      return;
    }

  } catch (error) {
    console.error("Call control failed:", error);

showSimpoCallNotice(
  error.message ||
  "That call control could not be completed."
);

  } finally {
    if (button.isConnected) {
      button.disabled = false;
    }
  }
});

/* CHECK FOR ADMIN MAGIC LINK CALLBACK */

void handleSimpoAdminMagicLinkCallback();

/* =========================================================
   SIMPOCHAT — GLOBAL STYLED NOTIFICATION SYSTEM
   STEP 1: Replace native browser alert()
   ========================================================= */

let simpoAlertQueue = [];
let simpoAlertIsOpen = false;

function simpoShowNextAlert() {
  if (simpoAlertIsOpen || !simpoAlertQueue.length) {
    return;
  }

  simpoAlertIsOpen = true;

  const message = simpoAlertQueue.shift();

  const overlay = document.createElement("div");
  overlay.className = "simpo-notice-overlay";

  overlay.innerHTML = `
    <section
      class="simpo-notice-card"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="simpoNoticeTitle"
    >
      <div class="simpo-notice-icon">
        <span>i</span>
      </div>

      <h2 id="simpoNoticeTitle">SimpoChat</h2>

      <p class="simpo-notice-message"></p>

      <button
        type="button"
        class="simpo-notice-button"
      >
        Okay
      </button>
    </section>
  `;

  overlay.querySelector(
    ".simpo-notice-message"
  ).textContent = message;

  document.body.appendChild(overlay);

  const closeButton = overlay.querySelector(
    ".simpo-notice-button"
  );

  closeButton.addEventListener("click", () => {
    overlay.classList.add("is-closing");

    setTimeout(() => {
      overlay.remove();
      simpoAlertIsOpen = false;
      simpoShowNextAlert();
    }, 160);
  });

  closeButton.focus();
}

window.alert = function(message) {
  simpoAlertQueue.push(
    String(message ?? "")
  );

  simpoShowNextAlert();
};


/* =========================================================
   SIMPOCHAT — STYLED CONFIRMATION DIALOG
   STEP 2
   ========================================================= */

function simpoConfirm(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "simpo-notice-overlay";

    overlay.innerHTML = `
      <section
        class="simpo-notice-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="simpoConfirmTitle"
      >
        <div class="simpo-notice-icon">
          <span>?</span>
        </div>

        <h2 id="simpoConfirmTitle">Confirm action</h2>

        <p class="simpo-notice-message"></p>

        <div class="simpo-confirm-actions">
          <button
            type="button"
            class="simpo-confirm-cancel"
          >
            Cancel
          </button>

          <button
            type="button"
            class="simpo-confirm-okay"
          >
            Continue
          </button>
        </div>
      </section>
    `;

    overlay.querySelector(
      ".simpo-notice-message"
    ).textContent = String(message ?? "");

    document.body.appendChild(overlay);

    const cancelButton = overlay.querySelector(
      ".simpo-confirm-cancel"
    );

    const okayButton = overlay.querySelector(
      ".simpo-confirm-okay"
    );

    let finished = false;

    function close(result) {
      if (finished) return;

      finished = true;
      overlay.classList.add("is-closing");

      setTimeout(() => {
        overlay.remove();
        resolve(result);
      }, 160);
    }

    cancelButton.addEventListener("click", () => {
      close(false);
    });

    okayButton.addEventListener("click", () => {
      close(true);
    });

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) {
        close(false);
      }
    });

    cancelButton.focus();
  });
}


/* =========================================================
   SIMPOCHAT — STYLED TEXT INPUT DIALOG
   STEP 3
   ========================================================= */

function simpoPrompt(message, defaultValue = "") {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "simpo-notice-overlay";

    overlay.innerHTML = `
      <section
        class="simpo-notice-card simpo-prompt-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="simpoPromptTitle"
      >
        <div class="simpo-notice-icon">
          <span>✎</span>
        </div>

        <h2 id="simpoPromptTitle">SimpoChat</h2>

        <p class="simpo-notice-message"></p>

        <input
          type="text"
          class="simpo-prompt-input"
          autocomplete="off"
        >

        <div class="simpo-confirm-actions">
          <button
            type="button"
            class="simpo-confirm-cancel"
          >
            Cancel
          </button>

          <button
            type="button"
            class="simpo-confirm-okay"
          >
            Continue
          </button>
        </div>
      </section>
    `;

    overlay.querySelector(
      ".simpo-notice-message"
    ).textContent = String(message ?? "");

    const input = overlay.querySelector(
      ".simpo-prompt-input"
    );

    input.value = String(defaultValue ?? "");

    document.body.appendChild(overlay);

    const cancelButton = overlay.querySelector(
      ".simpo-confirm-cancel"
    );

    const okayButton = overlay.querySelector(
      ".simpo-confirm-okay"
    );

    let finished = false;

    function close(result) {
      if (finished) return;

      finished = true;
      overlay.classList.add("is-closing");

      setTimeout(() => {
        overlay.remove();
        resolve(result);
      }, 160);
    }

    cancelButton.addEventListener("click", () => {
      close(null);
    });

    okayButton.addEventListener("click", () => {
      close(input.value);
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        close(input.value);
      }

      if (event.key === "Escape") {
        close(null);
      }
    });

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) {
        close(null);
      }
    });

    input.focus();
    input.select();
  });
}


/* =========================================================
   SIMPOCHAT — ANDROID PHONE BACK BUTTON
   ========================================================= */

(function installSimpoChatPhoneBack() {

  // Prevent duplicate installation.
  if (window.simpoChatBackHandlerInstalled) {
    return;
  }

  window.simpoChatBackHandlerInstalled = true;

  window.simpoChatLastHomeBackPress = 0;

  function showBackExitNotice(message) {

    let notice = document.getElementById(
      "simpo-back-exit-notice"
    );

    if (!notice) {

      notice = document.createElement("div");
      notice.id = "simpo-back-exit-notice";

      Object.assign(notice.style, {
        position: "fixed",
        left: "50%",
        bottom: "35px",
        transform: "translateX(-50%)",
        zIndex: "999999",
        background: "#29213f",
        color: "#ffffff",
        padding: "13px 20px",
        borderRadius: "12px",
        fontSize: "14px",
        textAlign: "center",
        maxWidth: "85%",
        boxShadow: "0 4px 18px rgba(0,0,0,0.25)"
      });

      document.body.appendChild(notice);

    }

    notice.textContent = message;
    notice.style.display = "block";

    clearTimeout(window.simpoBackNoticeTimer);

    window.simpoBackNoticeTimer = setTimeout(() => {
      notice.style.display = "none";
    }, 2200);

  }

  window.addEventListener("popstate", () => {

    const hasOpenModal =
      typeof modalRoot !== "undefined" &&
      modalRoot.innerHTML.trim();

    // Back closes an open modal first.
    if (hasOpenModal) {

      modalRoot.innerHTML = "";
       
       // A Back press used to close an editor
       // must never count as a Home exit press.
       window.simpoChatLastHomeBackPress = 0;
       
      // Restore a history entry for the current screen.
      window.history.pushState(
        state.screen === "home"
          ? { simpoChatBackGuard: true }
          : { simpoChatScreenEntry: true },
        "",
        window.location.href
      );

      return;
    }

    const hasPreviousScreen =
      Array.isArray(
        window.simpoChatNavigationStack
      ) &&
      window.simpoChatNavigationStack.length > 1;

    // If we are inside SimpoChat, restore the previous screen.
    if (
      typeof state !== "undefined" &&
      (
        state.screen !== "home" ||
        hasPreviousScreen
      )
    ) {

      window.simpoChatLastHomeBackPress = 0;

      void goBack();

      return;
    }

    // We are at Home.
    const now = Date.now();

    const previousPress =
      window.simpoChatLastHomeBackPress;

    // Second Back within two seconds: leave SimpoChat.
    if (
      previousPress &&
      now - previousPress <= 2000
    ) {

      window.simpoChatLastHomeBackPress = 0;

      showBackExitNotice(
        "You can now close SimpoChat."
      );

      // Move out of the app's remaining Home history entry.
      window.history.go(-1);

      return;
    }

    // First Back at Home.
    window.simpoChatLastHomeBackPress = now;

    showBackExitNotice(
      "Press back again to exit SimpoChat."
    );

    // Keep the first Back action inside SimpoChat.
    window.history.pushState(
      { simpoChatBackGuard: true },
      "",
      window.location.href
    );

  });

})();


/* =========================================
   SIMPOCHAT — SHARED SQUARE PHOTO CROPPER
   ========================================= */

(() => {
  if (window.simpoSquarePhotoCropperInstalled) return;
  window.simpoSquarePhotoCropperInstalled = true;

  window.simpoOpenSquarePhotoCropper = function (file) {
    return new Promise((resolve) => {
      if (!file || !file.type || !file.type.startsWith("image/")) {
        resolve(null);
        return;
      }

      const imageUrl = URL.createObjectURL(file);
      const overlay = document.createElement("div");
      overlay.className = "simpo-crop-overlay";

      overlay.innerHTML = `
        <div class="simpo-crop-panel">
          <div class="simpo-crop-header">
            <strong>Adjust photo</strong>
            <button type="button" data-crop-cancel aria-label="Close">×</button>
          </div>

          <p class="simpo-crop-instruction">
            Move the square to position your photo.
            Drag a corner to resize it.
          </p>

          <div class="simpo-crop-stage">
            <img class="simpo-crop-image" alt="Photo to crop">
            <div class="simpo-crop-selection">
              <span class="simpo-crop-handle top-left" data-corner="tl"></span>
              <span class="simpo-crop-handle top-right" data-corner="tr"></span>
              <span class="simpo-crop-handle bottom-left" data-corner="bl"></span>
              <span class="simpo-crop-handle bottom-right" data-corner="br"></span>
            </div>
          </div>

          <div class="simpo-crop-actions">
            <button type="button" data-crop-cancel class="simpo-crop-cancel">
              Cancel
            </button>
            <button type="button" data-crop-save class="simpo-crop-save">
              Use photo
            </button>
          </div>
        </div>
      `;

      const style = document.createElement("style");
      style.textContent = `
        .simpo-crop-overlay {
          position: fixed;
          inset: 0;
          z-index: 999999;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
          background: rgba(0,0,0,.88);
          box-sizing: border-box;
        }
        .simpo-crop-panel {
          width: 100%;
          max-width: 460px;
          padding: 18px;
          border-radius: 16px;
          background: #17191e;
          color: #fff;
          box-sizing: border-box;
          font-family: inherit;
          border-top: 3px solid #8b5cf6;
          box-shadow: 0 12px 40px rgba(139,92,246,.16);
        }
        .simpo-crop-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 17px;
        }
        .simpo-crop-header button {
          border: 0;
          background: transparent;
          color: #fff;
          font-size: 28px;
          cursor: pointer;
        }
        .simpo-crop-instruction {
          margin: 8px 0 14px;
          color: #b9bdc7;
          font-size: 12px;
          line-height: 1.5;
        }
        .simpo-crop-stage {
          position: relative;
          width: min(100%, 420px);
          height: min(54vh, 420px);
          margin: 0 auto;
          overflow: hidden;
          background: #08090b;
          touch-action: none;
          user-select: none;
        }
        .simpo-crop-image {
          position: absolute;
          display: block;
          max-width: none;
          max-height: none;
          pointer-events: none;
          user-select: none;
        }
        .simpo-crop-selection {
          position: absolute;
          border: 2px solid #8b5cf6;
          box-sizing: border-box;
          cursor: move;
          touch-action: none;
          box-shadow:
            0 0 0 9999px rgba(0,0,0,.52),
            0 0 12px rgba(139,92,246,.55);
        }
        .simpo-crop-handle {
          position: absolute;
          width: 18px;
          height: 18px;
          border: 2px solid #17191e;
          border-radius: 50%;
          background: #8b5cf6;
          box-shadow: 0 0 8px rgba(139,92,246,.65);
          box-sizing: border-box;
          touch-action: none;
        }
        .simpo-crop-handle.top-left {
          top: -9px; left: -9px; cursor: nwse-resize;
        }
        .simpo-crop-handle.top-right {
          top: -9px; right: -9px; cursor: nesw-resize;
        }
        .simpo-crop-handle.bottom-left {
          bottom: -9px; left: -9px; cursor: nesw-resize;
        }
        .simpo-crop-handle.bottom-right {
          bottom: -9px; right: -9px; cursor: nwse-resize;
        }
        .simpo-crop-actions {
          display: flex;
          gap: 10px;
          margin-top: 16px;
        }
        .simpo-crop-actions button {
          flex: 1;
          min-height: 44px;
          border: 0;
          border-radius: 9px;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
        }
        .simpo-crop-cancel {
          color: #fff;
          background: #343840;
        }
        .simpo-crop-save {
          color: #fff;
          background: linear-gradient(135deg, #a855f7, #7545ff);
          box-shadow: 0 4px 14px rgba(139,92,246,.25);
        }
      `;

      document.head.appendChild(style);
      document.body.appendChild(overlay);

      const stage = overlay.querySelector(".simpo-crop-stage");
      const img = overlay.querySelector(".simpo-crop-image");
      const selection = overlay.querySelector(".simpo-crop-selection");

      let imageBounds = null;
      let crop = null;
      let pointerMode = null;
      let pointerStart = null;
      let finished = false;

      function close(result) {
        if (finished) return;
        finished = true;
        URL.revokeObjectURL(imageUrl);
        overlay.remove();
        style.remove();
        resolve(result || null);
      }

      overlay.querySelectorAll("[data-crop-cancel]").forEach((button) => {
        button.addEventListener("click", () => close(null));
      });

      function drawCrop() {
        selection.style.left = crop.x + "px";
        selection.style.top = crop.y + "px";
        selection.style.width = crop.size + "px";
        selection.style.height = crop.size + "px";
      }

      function clampCrop() {
        const minSize = 50;
        const maxSize = Math.min(
          imageBounds.width,
          imageBounds.height
        );

        crop.size = Math.max(minSize, Math.min(crop.size, maxSize));
        crop.x = Math.max(
          imageBounds.left,
          Math.min(crop.x, imageBounds.left + imageBounds.width - crop.size)
        );
        crop.y = Math.max(
          imageBounds.top,
          Math.min(crop.y, imageBounds.top + imageBounds.height - crop.size)
        );
      }

      img.onload = () => {
        const stageWidth = stage.clientWidth;
        const stageHeight = stage.clientHeight;
        const scale = Math.min(
          stageWidth / img.naturalWidth,
          stageHeight / img.naturalHeight
        );

        const width = img.naturalWidth * scale;
        const height = img.naturalHeight * scale;

        img.style.width = width + "px";
        img.style.height = height + "px";
        img.style.left = ((stageWidth - width) / 2) + "px";
        img.style.top = ((stageHeight - height) / 2) + "px";

        imageBounds = {
          left: (stageWidth - width) / 2,
          top: (stageHeight - height) / 2,
          width,
          height
        };

        const initialSize = Math.min(width, height) * 0.8;

        crop = {
          x: imageBounds.left + (width - initialSize) / 2,
          y: imageBounds.top + (height - initialSize) / 2,
          size: initialSize
        };

        drawCrop();
      };

      img.onerror = () => close(null);
      img.src = imageUrl;

      selection.addEventListener("pointerdown", (event) => {
        if (!crop || !imageBounds) return;

        event.preventDefault();
        event.stopPropagation();

        const handle = event.target.closest("[data-corner]");
        pointerMode = handle
          ? handle.dataset.corner
          : "move";

        pointerStart = {
          x: event.clientX,
          y: event.clientY,
          crop: { ...crop }
        };

        selection.setPointerCapture(event.pointerId);
      });

      selection.addEventListener("pointermove", (event) => {
        if (!pointerMode || !pointerStart) return;

        const dx = event.clientX - pointerStart.x;
        const dy = event.clientY - pointerStart.y;
        const original = pointerStart.crop;

        if (pointerMode === "move") {
          crop.x = original.x + dx;
          crop.y = original.y + dy;
          clampCrop();
        } else {
          let size;
          let anchorX;
          let anchorY;

          if (pointerMode === "br") {
            anchorX = original.x;
            anchorY = original.y;
            size = Math.max(dx, dy) + original.size;
          } else if (pointerMode === "tl") {
            anchorX = original.x + original.size;
            anchorY = original.y + original.size;
            size = original.size - Math.min(dx, dy);
          } else if (pointerMode === "tr") {
            anchorX = original.x;
            anchorY = original.y + original.size;
            size = Math.max(dx + original.size, original.size - dy);
          } else {
            anchorX = original.x + original.size;
            anchorY = original.y;
            size = Math.max(original.size - dx, dy + original.size);
          }

          const maxSize = Math.min(
            imageBounds.width,
            imageBounds.height
          );

          size = Math.max(50, Math.min(size, maxSize));

          if (pointerMode === "br") {
            crop.x = anchorX;
            crop.y = anchorY;
          } else if (pointerMode === "tl") {
            crop.x = anchorX - size;
            crop.y = anchorY - size;
          } else if (pointerMode === "tr") {
            crop.x = anchorX;
            crop.y = anchorY - size;
          } else {
            crop.x = anchorX - size;
            crop.y = anchorY;
          }

          crop.size = size;
          clampCrop();
        }

        drawCrop();
      });

      function stopDragging() {
        pointerMode = null;
        pointerStart = null;
      }

      selection.addEventListener("pointerup", stopDragging);
      selection.addEventListener("pointercancel", stopDragging);

      overlay.querySelector("[data-crop-save]").addEventListener("click", () => {
        if (!crop || !imageBounds) return;

        const scaleX = img.naturalWidth / imageBounds.width;
        const scaleY = img.naturalHeight / imageBounds.height;

        const sourceX = (crop.x - imageBounds.left) * scaleX;
        const sourceY = (crop.y - imageBounds.top) * scaleY;
        const sourceSize = crop.size * scaleX;

        const canvas = document.createElement("canvas");
        canvas.width = 800;
        canvas.height = 800;

        const context = canvas.getContext("2d");
        context.drawImage(
          img,
          sourceX,
          sourceY,
          sourceSize,
          sourceSize,
          0,
          0,
          800,
          800
        );

        canvas.toBlob((blob) => {
          if (!blob) {
            close(null);
            return;
          }

          const croppedFile = new File(
            [blob],
            "simpochat-cropped-photo.jpg",
            { type: "image/jpeg", lastModified: Date.now() }
          );

          close(croppedFile);
        }, "image/jpeg", 0.92);
      });
    });
  };
})();
