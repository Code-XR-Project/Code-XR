# Talking in the room, and "Code XR"

Stories #367 (the people of a room talk to each other) and #1227 (the host gives the AI a prompt by saying its name). Both use one microphone, the voice runtime's, in the extension, the Code-XR IDE and `/code-xr`. The AI chat itself is in [README.md](README.md); manual checks, in [test-guide.md](test-guide.md).

## Using it

Everybody arrives **muted**. The button appears in the page when there is an AI chat to talk to or somebody else in the room.

| | Page | Headset |
|---|---|---|
| Mute and unmute | A click on the microphone, or **M** | A short press of **Y** or **B** |
| Talk to the AI alone, the room does not count | Hold the microphone button or **V** | Hold **Y** or **B** |
| Talk to the AI with no hands, unmuted | Say "Code XR" and the prompt | The same |
| Cancel a prompt | **Esc** | |

- With the microphone open, what a person says sounds in every other page of the room, on this computer, the local network and through a tunnel, from where their avatar stands. Their name tag turns blue while they speak.
- Each listener silences somebody or changes their volume (0 to 200 %) in the people panel (#1228). It is their own ear: nobody else notices, and it is kept if that person drops and comes back.
- Muted means that the computer's microphone is let go, and the server drops the voice of a muted page whatever that page sends.

### "Code XR"

Only the person of the computer that runs Code-XR can call the AI, while their microphone is open and a chat is there.

- What follows the name is the prompt, in the same breath or after it. It ends after **2 seconds of silence** (`PROMPT_SILENCE_SECONDS`) and goes to the chat. "Code XR" and nothing else waits 8 seconds for the words.
- The room goes on hearing the host during the prompt. The others sound at 15 % meanwhile, so the host can hear themselves think.
- Talking *about* it does not call it: "en Code XR hay un fallo", "the Code XR extension".
- **A guest cannot call it.** The voices of the others are never transcribed, only the host's own microphone is; what comes back into it through the loudspeakers is recognised as an echo (below); and the server refuses to transcribe or to pass a sentence to the chat for anybody who is not on this computer.

### The sign that the AI is listening

One colour, the green of "Listening" on the AI's face, and only for the person who is heard by the AI. The others see that person's name tag in green.

- **On a page**: the edge of the window lights up, whatever they are looking at, and the microphone button turns green.
- **In a headset**: a thin ring of light around the person, 1.5 m away and 55 cm below the eyes, still in the world.

Why a ring and not a frame around the view: what makes people dizzy is light fixed to the glasses, flashes and movement at the side of the view. The ring stays where it is while the head moves, like a horizon, and wherever they look there is a piece of it, under what they are looking at. It fades in and out in 300 ms, breathes a little with the voice and never flashes. When the person walks out of it, it goes out and comes back around them; it never slides. With reduced motion it is steady.

## How it works

| Piece | Role |
|---|---|
| `microphone.js` | The one capture of the page (AudioWorklet, the browser's own echo cancelling and noise suppression on), shared by push-to-talk, the room and "Code XR": the first to join opens it, the last to leave lets it go. Each block says how loud it is, whether it is a voice over the noise of the place, and whether it is an echo. |
| `voiceCodec.js` | A frame is 40 ms at 24 kHz in 488 bytes (IMA ADPCM, about 100 kbit/s while somebody speaks, nothing in silence). Each one is decoded by itself, so a lost one costs only itself. |
| `roomVoice.js` | Sends the frames, plays the others' (one short queue per person that grows with a bad connection, 40 to 400 ms, and drops what is too late), and keeps who is silenced. `window.CodeXRRoomVoice` is its interface for the rest of the page. |
| `core/server/collaboration/voiceRelay.ts` | The server's half: binary messages of the room's own WebSocket, passed to everybody else with the speaker's participant id in front. Nothing is stored, decoded or transcribed. Limited to 40 frames a second for each page. |
| `sameRoom.js` | Finds which devices of the session are in this same real room, so they do not play each other (below). |
| Room message `microphone` { state: off \| on \| prompt } | What a page says of its microphone; the participant carries it (`microphone`), so who arrives later knows too. `prompt` counts only from this computer. |
| `wakePhrase.js`, `spokenPrompt.js` | The host's speech, cut at its pauses, is written by the same local model as push-to-talk (Parakeet, #1175) and searched for the name. The model has never heard it, so it writes "Codex R", "Cod XR", "QTXR"...: the list has the spellings it gave. |
| `promptSign.js` | The sign. |

**Why the room's WebSocket and not WebRTC.** A call between two networks needs a TURN server of somebody, or fails on many of them; the room already reaches everybody who may be in it, through the same link, key and code, and expelling somebody cuts their voice with the socket. The cost is TCP: a lost packet delays what follows, which the queue absorbs.

**Echo.** The browser cancels what its own page plays, more or less well. What is left is found by comparing how loud the microphone was during the last two seconds with how loud the page sounded up to 0.6 s before: over 0.75 of likeness it is an echo. In a simulation with 40 human recordings, 98 % of the echoes were over 0.85 and 98 % of the people, also speaking over somebody, under 0.67. An echo is not sent to the room and cannot call the AI. It takes about a second of voice to be sure: with a browser that cancels nothing, that first second does come back.

**Two devices in one room (#1248).** A phone beside the computer hears its own voice from the computer's loudspeakers and sends it again, louder each time, until it howls. Muting the computer does not help: that closes its microphone, not its loudspeakers. No browser can cancel it, since each knows only what its own page plays.

`sameRoom.js` looks in what the microphone hears now for what the same microphone heard 0.12 to 1.2 seconds before (a cross-correlation levelled over the spectrum, four times a second while somebody speaks, about 2 ms each). When the same delay stands out twice in a row, the page tells the room (`microphone-apart { people }`, kept as `apart` in the participant) and neither device plays the other. The first time everybody is put apart, which stops the howl at once. If the voice still comes back, it was something else (music) and they are all put back. With several people, each sounds again in turn until the ones in the room are known. Whoever speaks is told once. It is forgotten when that person leaves the session, or when the microphone is opened after 10 minutes.

In a simulation with recordings of 60 people and random rooms, loudspeakers from a quarter to one and a half times as loud as the voice were cut in 1.3 to 2.6 seconds of speech, always with the right devices; 52 minutes of people talking without a loop gave no false alarm. That first second or two of echo is still heard, once per session.

## Measured

On a 4-core cloud machine, with three real browsers (`room-voice.cjs`), from the mouth of one person to the loudspeakers of another: **about 260 ms** on the same network and **310 to 340 ms** through a stand-in tunnel with 80 ms each way.

"Code XR" in 54 synthetic sentences of six voices, in Spanish and English, was recognised in about 47. A small model made for keywords (sherpa-onnx) found half of them at best, so nothing else is downloaded.

## Limits

- Over plain `http` a browser gives no microphone to another device: they hear, and cannot talk. The message says so.
- A browser gives a new page no sound before the first click, key or touch; the page says that somebody is talking.
- Two views of one person on one computer are one voice: the one used last plays.
- The DOM visualization has no voice.
- Not measured yet: real microphones and loudspeakers in one room after #1248, a real tunnel, a headset, and "Code XR" said by many people.

## Tests

- `test/analysis/roomVoice.test.cjs`: the frames, the voice and echo detectors, the spellings of the name, the prompt, who hears whom.
- `test/servers/voiceRelay.test.cjs`: the server's half with real sockets.
- `test/runners/run-voice-harness.cjs`: the button, the keys, "Code XR" and the sign in a browser.
- `test/manual/collaboration-e2e/room-voice.cjs`: the host, a guest on the network and one through the tunnel talk, with the real speech model, loudspeakers into the microphone, and a guest who says "Code XR", and a guest beside the host's loudspeakers.
