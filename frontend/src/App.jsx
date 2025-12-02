import React, { useEffect, useRef, useState } from "react";
import * as LiveKitModule from "livekit-client";
import axios from "axios";
import "./App.css";

const BACKEND = import.meta.env.VITE_BACKEND_URL || "http://localhost:3000";
const ROOM_NAME = import.meta.env.VITE_ROOM_NAME || "weather-room";

function resolveRoomConstructor() {
  if (LiveKitModule && typeof LiveKitModule.Room === "function")
    return LiveKitModule.Room;
  if (
    LiveKitModule?.default &&
    typeof LiveKitModule.default.Room === "function"
  )
    return LiveKitModule.default.Room;
  if (LiveKitModule && typeof LiveKitModule === "function")
    return LiveKitModule;
  if (typeof window !== "undefined" && window.LiveKitClient?.Room)
    return window.LiveKitClient.Room;
  return null;
}

const RoomCtor = resolveRoomConstructor();

export default function App() {
  const [identity, setIdentity] = useState(
    () => "user" + Math.random().toString(36).slice(2, 6)
  );
  const [status, setStatus] = useState("Not connected");
  const [connected, setConnected] = useState(false);
  const [logs, setLogs] = useState([]);
  const [listening, setListening] = useState(false);
  const roomRef = useRef(null);
  const recognitionRef = useRef(null);
  const localParticipantRef = useRef(null);
  const isRecognitionActiveRef = useRef(false);
  const recognitionTimeoutRef = useRef(null);

  function log(...args) {
    const time = new Date().toLocaleTimeString();
    setLogs((l) => [`${time} — ${args.join(" ")}`, ...l].slice(0, 200));
  }

  async function fetchToken(identityVal, room = ROOM_NAME) {
    const url = `${BACKEND}/token`;
    const resp = await axios.get(url, {
      params: { identity: identityVal, room },
    });
    return resp.data;
  }

  async function handleJoin() {
    if (!RoomCtor) {
      log("LiveKit Room constructor not found. Check console for details.");
      console.error(
        "LiveKitModule:",
        LiveKitModule,
        "window.LiveKitClient:",
        window.LiveKitClient
      );
      return setStatus("Failed: LiveKit missing");
    }

    try {
      setStatus("Requesting token...");
      log("Requesting token for", identity);
      const { token, url } = await fetchToken(identity, ROOM_NAME);
      if (!token || typeof token !== "string") {
        throw new Error("Invalid token from backend");
      }

      setStatus("Connecting...");
      const room = new RoomCtor();

      await room.connect(url, token, {
        audio: true,
        video: false,
        autoSubscribe: true,
      });

      roomRef.current = room;
      localParticipantRef.current = room.localParticipant;
      setConnected(true);
      setStatus(`Connected as ${identity}`);
      log("Connected to room", room.name || ROOM_NAME, "as", identity);

      setupDataChannel(room);

      room.on("disconnected", () => {
        log("Disconnected from room");
        setConnected(false);
        setStatus("Not connected");
        roomRef.current = null;
        localParticipantRef.current = null;
      });

      room.on("dataReceived", (payload, participant, kind) => {
        try {
          const decoder = new TextDecoder();
          const text = decoder.decode(payload);
          const data = JSON.parse(text);

          if (data.type === "assistant_reply") {
            log("Assistant (data):", data.text);
            speak(data.text);
          } else {
            log("Data received:", text);
          }
        } catch (e) {
          log("Data decode error:", e.message);
        }
      });
    } catch (err) {
      console.error(err);
      log("Join failed: " + (err.message || err));
      setStatus("Connect failed");
    }
  }

  function setupDataChannel(room) {
    try {
      if (
        room.localParticipant &&
        typeof room.localParticipant.publishData === "function"
      ) {
        log("Using LiveKit publishData API");
        return;
      }

      if (typeof room.createDataChannel === "function") {
        const dc = room.createDataChannel("assistant");
        dc.onmessage = (ev) => {
          try {
            const payload = JSON.parse(ev.data);
            if (payload.type === "assistant_reply") {
              log("Assistant (dc):", payload.text);
              speak(payload.text);
            } else {
              log("Data channel msg:", ev.data);
            }
          } catch (e) {
            log("Data channel raw:", ev.data);
          }
        };
        log("Data channel created");
      } else {
        log(
          "Using modern LiveKit data API (no explicit channel creation needed)"
        );
      }
    } catch (e) {
      console.warn("Data channel setup error:", e);
      log("Data channel not available, using REST API only");
    }
  }

  function handleLeave() {
    const room = roomRef.current;
    if (room) {
      room.disconnect();
      roomRef.current = null;
      localParticipantRef.current = null;
    }
    setConnected(false);
    setStatus("Not connected");
    log("Left room");

    if (isRecognitionActiveRef.current) {
      stopListening();
    }
  }

  useEffect(() => {
    if (
      !("webkitSpeechRecognition" in window) &&
      !("SpeechRecognition" in window)
    ) {
      log("Web Speech API not supported in this browser. Use Chrome/Edge.");
      return;
    }

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;

    recognition.onstart = () => {
      isRecognitionActiveRef.current = true;
      setListening(true);

      recognitionTimeoutRef.current = setTimeout(() => {
        if (isRecognitionActiveRef.current) {
          log("Auto-stopping (no speech detected)");
          stopListening();
        }
      }, 10000);
    };

    recognition.onresult = async (ev) => {
      if (recognitionTimeoutRef.current) {
        clearTimeout(recognitionTimeoutRef.current);
      }

      const text = ev.results[0][0].transcript;
      log("You said:", text);
      setListening(false);
      isRecognitionActiveRef.current = false;

      try {
        const resp = await axios.post(`${BACKEND}/weather`, { text });
        const reply = resp.data.reply;
        log("Assistant:", reply);
        speak(reply);
      } catch (e) {
        log("Weather fetch error: " + (e.response?.data?.error || e.message));
        speak("Sorry, I could not fetch the weather right now.");
      }

      const room = roomRef.current;
      if (room && localParticipantRef.current) {
        try {
          const payload = JSON.stringify({ type: "user_query", text });
          const encoder = new TextEncoder();
          const data = encoder.encode(payload);

          if (typeof localParticipantRef.current.publishData === "function") {
            await localParticipantRef.current.publishData(data, {
              reliable: true,
            });
            log("Sent query via publishData");
          } else {
            log("publishData not available");
          }
        } catch (e) {
          console.warn("Failed to send data:", e);
          log("Data send error:", e.message);
        }
      }
    };

    recognition.onerror = (e) => {
      if (recognitionTimeoutRef.current) {
        clearTimeout(recognitionTimeoutRef.current);
      }

      if (e.error === "no-speech") {
        log("No speech detected - try speaking clearly");
      } else if (e.error === "aborted") {
        log("Recognition stopped");
      } else if (e.error === "network") {
        log("Network timeout - no speech detected within time limit");
      } else {
        log("Recognition error:", e.error);
      }

      setListening(false);
      isRecognitionActiveRef.current = false;
    };

    recognition.onend = () => {
      if (recognitionTimeoutRef.current) {
        clearTimeout(recognitionTimeoutRef.current);
      }

      setListening(false);
      isRecognitionActiveRef.current = false;
    };

    recognitionRef.current = recognition;

    return () => {
      if (recognitionTimeoutRef.current) {
        clearTimeout(recognitionTimeoutRef.current);
      }
      if (recognition.stop) recognition.stop();
    };
  }, []);

  function startListening() {
    const rec = recognitionRef.current;
    if (!rec) {
      log("STT not available");
      return;
    }

    if (isRecognitionActiveRef.current) {
      return;
    }

    try {
      rec.start();
      log("🎤 Listening...");
    } catch (e) {
      if (e.message && e.message.includes("already started")) {
        isRecognitionActiveRef.current = true;
        setListening(true);
      } else {
        log("Recognition start failed:", e.message || e);
      }
    }
  }

  function stopListening() {
    const rec = recognitionRef.current;
    if (!rec) return;

    if (!isRecognitionActiveRef.current) {
      return;
    }

    try {
      rec.stop();
    } catch (e) {
      log("Recognition stop failed:", e.message || e);
    } finally {
      setListening(false);
      isRecognitionActiveRef.current = false;
      if (recognitionTimeoutRef.current) {
        clearTimeout(recognitionTimeoutRef.current);
      }
    }
  }

  function speak(text) {
    if (!text) return;
    try {
      window.speechSynthesis.cancel();

      const ut = new SpeechSynthesisUtterance(text);
      ut.lang = "en-IN";
      ut.rate = 0.9;
      window.speechSynthesis.speak(ut);
    } catch (e) {
      log("SpeechSynthesis failed:", e.message || e);
    }
  }

  async function testWeather() {
    try {
      const resp = await axios.post(`${BACKEND}/weather`, {
        text: "What's the weather in Mumbai?",
      });
      const reply = resp.data.reply;
      log("Test reply:", reply);
      speak(reply);
    } catch (e) {
      log("Test failed:", e.response?.data?.error || e.message);
    }
  }

  const getLogType = (logText) => {
    if (logText.includes("error") || logText.includes("failed")) return "error";
    if (logText.includes("Assistant") || logText.includes("You said"))
      return "success";
    return "info";
  };

  return (
    <div className="app-container">
      <div className="app-card">
        {/* Header */}
        <header className="app-header">
          <div className="header-icon">🎙️</div>
          <h1 className="header-title">LiveKit Weather Assistant</h1>
          <p className="header-subtitle">
            Real-time voice interaction powered by LiveKit
          </p>
        </header>

        {/* Connection Section */}
        <section className="connection-section">
          <div className="connection-controls">
            <div className="input-group">
              <label className="input-label">Your Identity</label>
              <input
                className={`input-field ${connected ? "input-disabled" : ""}`}
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
                disabled={connected}
              />
            </div>

            <div className="button-group">
              <button
                className={`btn btn-primary ${connected ? "btn-disabled" : ""}`}
                onClick={handleJoin}
                disabled={connected}
              >
                {connected ? "✓ Connected" : "Connect"}
              </button>

              <button
                className={`btn btn-danger ${!connected ? "btn-disabled" : ""}`}
                onClick={handleLeave}
                disabled={!connected}
              >
                Disconnect
              </button>
            </div>
          </div>

          {/* Status Badge */}
          <div className="status-container">
            <div
              className={`status-badge ${
                connected ? "status-connected" : "status-disconnected"
              }`}
            >
              <span className="status-indicator"></span>
              {status}
            </div>
          </div>
        </section>

        {/* Voice Control Section */}
        <section className="voice-section">
          <h2 className="section-title">Voice Controls</h2>

          <div className="voice-controls">
            <button
              className={`btn-voice ${listening ? "btn-voice-active" : ""} ${
                !connected ? "btn-disabled" : ""
              }`}
              onPointerDown={(e) => {
                e.preventDefault();
                startListening();
              }}
              onPointerUp={(e) => {
                e.preventDefault();
                stopListening();
              }}
              onPointerLeave={(e) => {
                if (listening) {
                  e.preventDefault();
                  stopListening();
                }
              }}
              disabled={!connected}
            >
              <div className="btn-voice-content">
                <div className="btn-voice-icon">{listening ? "🎤" : "🎙️"}</div>
                <div className="btn-voice-text">
                  {listening ? "Listening... Release to Send" : "Hold to Talk"}
                </div>
              </div>
              {listening && <div className="pulse-ring"></div>}
            </button>

            <button className="btn-test" onClick={testWeather}>
              <div className="btn-test-content">
                <div className="btn-test-icon">🌤️</div>
                <div className="btn-test-text">Test Weather (Mumbai)</div>
              </div>
            </button>
          </div>

          <p className="voice-hint">
            💡 <strong>Tip:</strong> Press and hold the button, speak clearly,
            then release when done. Auto-stops after 10 seconds.
          </p>
        </section>

        {/* Activity Log */}
        {/* <section className="log-section">
          <div className="log-header">
            <h2 className="section-title">Activity Log</h2>
            <button className="btn btn-clear" onClick={() => setLogs([])}>
              Clear
            </button>
          </div>

          <div className="log-container">
            {logs.length === 0 ? (
              <div className="log-empty">
                📋 Activity logs will appear here...
              </div>
            ) : (
              logs.map((l, i) => (
                <div
                  key={i}
                  className={`log-entry log-${getLogType(l)} ${
                    i === 0 ? "log-entry-new" : ""
                  }`}
                >
                  {l}
                </div>
              ))
            )}
          </div>
        </section> */}

        {/* Footer */}
        {/* <footer className="app-footer">
          <p className="footer-info">
            🌐 Backend: <code className="footer-code">{BACKEND}</code>
          </p>
          <p className="footer-info">
            🔊 Best experienced on Chrome or Edge browsers
          </p>
        </footer> */}
      </div>
    </div>
  );
}
