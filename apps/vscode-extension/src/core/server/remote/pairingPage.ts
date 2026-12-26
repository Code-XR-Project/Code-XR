import { escapeHtml } from '../../common/escapeHtml';
import type * as http from 'http';
import { sendErrorResponse } from '../http/httpRespond';
import { CODEXR_BRAND_MARK_SVG } from './brandMark';

/**
 * Guest-facing pages served over the Cloudflare tunnel, and the one that asks
 * its name to a device of the local network (#1203).
 *
 * These are the only CodeXR screens a remote guest sees before joining, so they
 * follow the product site's identity (black canvas, neon-blue accent, glass
 * card). Everything is inlined on purpose: the response CSP is
 * `default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`
 * with no `img-src`, and an unpaired guest is not authorised to fetch any
 * static asset — so external stylesheets, web fonts and `data:` images would
 * all fail. Keep every addition self-contained.
 */

/**
 * Design tokens mirrored from the product site (same names, same values), so
 * the first CodeXR screen a guest ever sees belongs to the same family as the
 * marketing pages: flat slate surfaces, a muted steel-blue accent carrying
 * DARK text, hairline edges and a single soft card shadow. No glass, no neon
 * glow, no gradient text — the previous look predates the site redesign.
 */
const PAGE_STYLES = `
:root{
  --surface:#0e141b;
  --surface-raised:#151d26;
  --surface-sunken:#0a0f15;
  --ink:#e6ebf0;
  --ink-muted:#a3b1bf;
  --ink-faint:#66778a;
  --edge:#26313e;
  --accent:#7ba7cc;
  --accent-strong:#9dbfda;
  --on-accent:#0e141b;
  --shadow-card:0 1px 2px rgb(0 0 0 / .4),0 10px 30px -16px rgb(0 0 0 / .5);
}
*{box-sizing:border-box}
html,body{height:100%}
body{
  margin:0;
  /* The site's hero gradient: raised surface fading into the page surface. */
  background:var(--surface) linear-gradient(var(--surface-raised),var(--surface) 60%) no-repeat;
  color:var(--ink);
  font-family:"Inter Variable",Inter,Poppins,Roboto,system-ui,-apple-system,"Segoe UI",sans-serif;
  font-size:16px;
  line-height:1.6;
  display:grid;
  place-items:center;
  padding:32px 16px;
  -webkit-font-smoothing:antialiased;
}

main{position:relative;width:min(460px,100%)}
.brand{display:flex;align-items:center;gap:10px;justify-content:center;margin-bottom:22px}
.brand-mark{width:28px;height:28px;color:var(--ink);flex:none}
/* "Code-" in ink, "XR" in accent: the site's wordmark, no gradient. */
.wordmark{font-size:1.35rem;font-weight:800;letter-spacing:-.025em;color:var(--ink)}
.wordmark .wordmark-accent{color:var(--accent)}
.card{
  background:var(--surface-raised);
  border:1px solid var(--edge);
  border-radius:12px;
  padding:28px 26px;
  box-shadow:var(--shadow-card);
}
h1{margin:0 0 6px;font-size:1.5rem;font-weight:700;color:var(--ink);letter-spacing:-.025em}
.lede{margin:0 0 22px;color:var(--ink-muted);font-size:.94rem}
.section-label{
  margin:0 0 10px;font-size:.7rem;font-weight:600;letter-spacing:.025em;text-transform:uppercase;
  color:var(--accent);
}

fieldset{border:0;padding:0;margin:0 0 16px}
legend{padding:0}
.choice{
  display:flex;align-items:center;gap:10px;
  padding:11px 13px;margin-bottom:8px;cursor:pointer;
  background:var(--surface-sunken);
  border:1px solid var(--edge);
  border-radius:8px;
  color:var(--ink-muted);font-size:.94rem;
  transition:border-color .15s,background .15s,color .15s;
}
.choice:hover{border-color:var(--accent)}
.choice:has(input:checked){border-color:var(--accent);background:rgb(123 167 204 / .1);color:var(--ink)}
.choice input{width:auto;margin:0;accent-color:var(--accent);flex:none}

label.field{display:block;margin:0 0 6px;font-size:.82rem;font-weight:600;color:var(--ink-muted)}
input[type=text],input:not([type]),#name,#code{
  width:100%;padding:12px 14px;
  background:var(--surface-sunken);
  border:1px solid var(--edge);
  border-radius:8px;
  color:var(--ink);font-size:1rem;font-family:inherit;
  transition:border-color .15s,box-shadow .15s;
}
input::placeholder{color:var(--ink-faint)}
input:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgb(123 167 204 / .25)}
input:disabled{opacity:.55;cursor:not-allowed}
#code{
  margin-top:4px;
  text-align:center;
  font-size:1.6rem;font-weight:700;
  letter-spacing:.42em;text-indent:.42em;
  color:var(--ink);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
.hint{margin:8px 0 0;color:var(--ink-muted);font-size:.85rem}

button{
  width:100%;min-height:44px;margin-top:16px;padding:12px 24px;
  background:var(--accent);color:var(--on-accent);
  border:0;border-radius:8px;
  font-family:inherit;font-size:1rem;font-weight:600;
  cursor:pointer;
  transition:background .15s,transform .05s;
}
button:hover:not(:disabled){background:var(--accent-strong)}
button:active:not(:disabled){transform:translateY(1px)}
button:focus-visible{outline:2px solid var(--accent-strong);outline-offset:2px}
button:disabled{opacity:.45;cursor:not-allowed}
button.secondary{margin-top:10px;background:none;color:var(--ink);border:1px solid var(--edge)}
button.secondary:hover:not(:disabled){background:none;border-color:var(--accent)}

#status{margin:16px 0 0;min-height:1.2em;font-size:.9rem;color:var(--ink-muted);text-align:center}
#status.error{
  color:#f0a9a9;text-align:left;
  background:rgb(220 120 120 / .1);
  border:1px solid rgb(220 120 120 / .3);
  border-radius:8px;padding:10px 12px;
}
#code,#confirm,#again{display:none}
.footnote{margin:18px 0 0;text-align:center;color:var(--ink-faint);font-size:.78rem}

@media (max-width:480px){
  .card{padding:22px 18px}
  #code{font-size:1.35rem;letter-spacing:.3em;text-indent:.3em}
}
`;

function shell(title: string, body: string, script = ''): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${title}</title>
<style>${PAGE_STYLES}</style>
</head>
<body>
<main>
<div class="brand">${CODEXR_BRAND_MARK_SVG}<span class="wordmark">Code-<span class="wordmark-accent">XR</span></span></div>
${body}
</main>
${script ? `<script>${script}</script>` : ''}
</body></html>`;
}

/**
 * The two-step pairing page: pick an identity, request access, then enter the
 * six-digit code the host reads out.
 */
export function renderPairingPage(invitationToken: string): string {
    const tokenLiteral = JSON.stringify(invitationToken);

    const body = `<div class="card">
<h1>Join the XR session</h1>
<p class="lede">Connect to a Code-XR workspace shared across networks.</p>
<section id="identity-step">
<p class="section-label">Step 1 · How you appear</p>
<fieldset>
<label class="choice"><input type="radio" name="identity" value="anonymous" checked> Continue without a name</label>
<label class="choice"><input type="radio" name="identity" value="custom"> Use a custom name</label>
</fieldset>
<label class="field" for="name">Display name</label>
<input id="name" maxlength="32" disabled>
<p id="identity-hint" class="hint">The others will see you with this name.</p>
<p class="hint">Then ask the host for the temporary six-digit code.</p>
</section>
<button id="request">Request access</button>
<input id="code" inputmode="numeric" maxlength="6" placeholder="000000" disabled>
<button id="confirm" disabled>Connect</button>
<button id="again" type="button" class="secondary">Ask again</button>
<p id="status" aria-live="polite"></p>
</div>
<p class="footnote">Temporary link · the host can revoke it at any time</p>`;

    const script = `
const invitationToken=${tokenLiteral},KEPT='codexr:asked:'+invitationToken;let requestId='',identityToken='',anonymousAlias='';
/* A phone may drop the page while its owner reads the code in another app (#1384). */
function keep(id){requestId=id;try{if(id)sessionStorage.setItem(KEPT,id);else sessionStorage.removeItem(KEPT)}catch{}}
const status=document.querySelector('#status'),code=document.querySelector('#code'),confirmButton=document.querySelector('#confirm'),nameInput=document.querySelector('#name'),requestButton=document.querySelector('#request'),againButton=document.querySelector('#again');
function selectedMode(){return document.querySelector('input[name="identity"]:checked').value}
function updateIdentityMode(){const custom=selectedMode()==='custom';nameInput.disabled=!custom;nameInput.value=custom?'':anonymousAlias;document.querySelector('#identity-hint').textContent=custom?'Use between 2 and 32 characters.':'The others will see you with this name.'}
document.querySelectorAll('input[name="identity"]').forEach(input=>input.onchange=updateIdentityMode);
function say(text,error){status.className=error?'error':'';status.textContent=text}
const NO_ANSWER='The session did not answer. Check your connection and try again.';
const REFUSALS={400:'Use a name between 2 and 32 characters.',403:'The host removed you from this session.',404:'This invitation is not valid or is no longer available.',429:'Too many people are asking to enter. Wait a few minutes and try again.'};
/** The answer, with status 0 when there was none, or Cloudflare answered that the tunnel is down. */
async function post(path,body){try{const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return{ok:response.ok,status:response.status<500?response.status:0,data:await response.json().catch(()=>({}))}}catch{return{ok:false,status:0,data:{}}}}
function show(step){const asking=step==='identity';document.querySelector('#identity-step').style.display=requestButton.style.display=asking?'':'none';code.style.display=confirmButton.style.display=againButton.style.display=asking?'none':'block';code.disabled=confirmButton.disabled=asking}
async function prepareIdentity(){requestButton.disabled=true;say('Preparing identity...');const answer=await post('/api/remote/identity',{invitationToken});requestButton.disabled=answer.status===404;if(!answer.ok){say(REFUSALS[answer.status]||NO_ANSWER,true);return false}identityToken=answer.data.identityToken;anonymousAlias=answer.data.anonymousAlias;if(selectedMode()!=='custom')nameInput.value=anonymousAlias;say('');return true}
const requestAccess=()=>{const mode=selectedMode();return post('/api/remote/pair/request',{invitationToken,clientKind:'browser',identityToken,identityMode:mode,customName:mode==='custom'?nameInput.value:''})};
requestButton.onclick=async()=>{
if(!identityToken&&!await prepareIdentity())return;
requestButton.disabled=true;say('Requesting access...');let answer=await requestAccess();
/* The identity ran out while the page was open. */
if(answer.status===401){identityToken='';if(!await prepareIdentity())return;requestButton.disabled=true;say('Requesting access...');answer=await requestAccess()}
requestButton.disabled=false;
if(!answer.ok){say(REFUSALS[answer.status]||NO_ANSWER,true);return}
identityToken='';keep(answer.data.requestId);show('code');say('Request sent. Enter the code the host gives you.');code.value='';code.focus()};
const OVER={409:'Your network changed since you asked. Ask to enter again.',410:'The request ran out. Ask to enter again.',429:'Too many wrong codes. Ask to enter again.'};
confirmButton.onclick=async()=>{confirmButton.disabled=true;say('Verifying...');const answer=await post('/api/remote/pair/confirm',{requestId,code:code.value});confirmButton.disabled=false;
if(answer.ok){keep('');location.replace(answer.data.browserUrl);return}
if(OVER[answer.status]){keep('');show('identity');say(OVER[answer.status],true);return}
say(answer.status?answer.data.message||'The code is not valid.':NO_ANSWER,true);if(answer.status)code.value='';code.focus()};
/* The request may have run out, or carry a name written wrong. */
againButton.onclick=()=>{keep('');show('identity');return prepareIdentity()};
try{requestId=sessionStorage.getItem(KEPT)||''}catch{}
if(requestId){show('code');say('Enter the code the host gives you.')}else prepareIdentity();
`;

    return shell('Join Code-XR', body, script);
}

/**
 * #1203: asks its name to a device of the local network, once per scene. The
 * link has let it in already, so there is no code; the last name used in this
 * browser is written in the field.
 */
export function renderVisitorNamePage(): string {
    const body = `<form class="card" id="visitor">
<h1>Join the XR session</h1>
<p class="lede">You are opening a scene that somebody shares on this network.</p>
<label class="field" for="name">Your name</label>
<input id="name" maxlength="32" autocomplete="nickname" autofocus>
<p class="hint">The others see it over your avatar. Between 2 and 32 characters.</p>
<button id="enter" type="submit">Enter</button>
<button id="anonymous" type="button" class="secondary">Enter without a name</button>
<p id="status" aria-live="polite"></p>
</form>`;

    const script = `
const KEY='codexr:visitor-name',nameInput=document.querySelector('#name'),status=document.querySelector('#status'),buttons=document.querySelectorAll('button');
try{nameInput.value=localStorage.getItem(KEY)||''}catch{}
function say(text){status.className=text?'error':'';status.textContent=text}
async function enter(name){say('');buttons.forEach(button=>button.disabled=true);try{
const response=await fetch('/api/collaboration/name',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name})});
if(!response.ok)throw new Error();
if(name){try{localStorage.setItem(KEY,name)}catch{}}
location.reload();
}catch{buttons.forEach(button=>button.disabled=false);say('The scene did not answer. Ask the person who shares it whether it is still open.')}}
document.querySelector('#visitor').onsubmit=event=>{event.preventDefault();const name=nameInput.value.trim();
if([...name].length<2){say('Write your name, or enter without one.');nameInput.focus();return}
enter(name)};
document.querySelector('#anonymous').onclick=()=>enter('');
`;

    return shell('Join Code-XR', body, script);
}

/**
 * Shown instead of raw JSON when a guest opens an invitation link that is
 * expired, already consumed, or malformed, or that is not for them any more.
 */
export function renderInvitationErrorPage(title: string, message: string): string {
    const body = `<div class="card">
<h1>${escapeHtml(title)}</h1>
<p class="lede">${escapeHtml(message)}</p>
</div>
<p class="footnote">Invitation links are temporary by design</p>`;

    return shell('Code-XR · invitation unavailable', body);
}

/** Sends one of these pages. Everything they need is inlined, so the policy stays as tight as the pairing flow requires. */
export function sendGuestPage(response: http.ServerResponse, statusCode: number, html: string): void {
    response.writeHead(statusCode, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
    });
    response.end(html);
}

/** Whether a browser asks for something to show: it gets an answer to read, a program gets JSON. */
export const isPage = (request: http.IncomingMessage): boolean => request.method === 'GET' && String(request.headers.accept ?? '').includes('text/html');

/** Answers who comes without an invitation, or whose session ended (#1383). */
export function sendNotInvited(request: http.IncomingMessage, response: http.ServerResponse): void {
    if (isPage(request)) {
        sendGuestPage(response, 404, renderInvitationErrorPage(
            'Enter with the invitation link',
            'This address does not let anybody in by itself. Open the link that the host shared with you, or ask them for it. If you were in this scene before, your session has ended: the same link lets you ask to enter again.',
        ));
    } else {
        sendErrorResponse(response, 404, 'Resource not found');
    }
}
