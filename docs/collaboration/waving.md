# Waving goodbye (#1563)

The avatar of a person raises an arm, waves and lowers it, in 3.2 seconds. Everybody
in the room sees it, in every analysis and from every host, and the AI on the virtual
screen of Agent Flow waves back with the sub-agents that are out.

## How to start it

There is no button or key. From the page of the person who waves (a recording, a test,
the console of the browser):

```js
window.CodeXRCollaborationRuntime.getClient().wave();
```

- One call, one person. For everybody to wave, call it in the page of each one; half a
  second between them looks better than all at once.
- Nobody sees their own avatar: film from another page.
- The AI answers the first wave and does not start over while it is waving. It answers
  too when the only person in the room waves.
- The AI's face moves only while the screen is in the view of that page.
- Stand still: walking ends the gesture.
- It follows the clock of the scene, so a recorder that draws frame by frame gets all of it.
  The message goes through the server: leave some 300 ms of real time after the call,
  before the next frame.

To film with no room, on the page that films: `entity.components['codexr-avatar'].wave()`
for an avatar and `CodeXRAgentCallRuntime.__testing.waveBack()` for the AI.

## How it works

- `avatar-wave` from the page to the server, which tells the whole room who waves:
  the name comes from the connection, so nobody can make somebody else wave. One per
  second and page (`src/core/server/collaboration/waves.ts`).
- The gesture is the `Wave` of the model (Robot Expressive) with the swing of the hand
  played three times instead of one: `goodbyeClip` in `codexrAvatarRuntime.js`, used by
  the avatars and by the AI.
- An avatar drawn without the model (far away, or not downloaded) gets an arm while it waves.

## Tests

`test/servers/avatarWave.test.cjs`, `test/collaboration/avatarTick.test.cjs`,
`test/analysis/agentCallRuntime.test.cjs`, and a real scene with three people:
`node test/manual/collaboration-e2e/waves.cjs`.
