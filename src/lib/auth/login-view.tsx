import React from "react";
import { renderToStaticMarkup } from "react-dom/server.edge";

export type LoginViewOptions = {
  state?: "email" | "code";
  email?: string;
  error?: string;
  returnTo?: string;
  unavailable?: boolean;
};

const themeBoot = `(() => {
  try {
    const saved = localStorage.getItem('a404-theme');
    const theme = saved === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  } catch (_) {}
})();`;

const styles = String.raw`
:root{--canvas:#fbfbfd;--surface:#ffffff;--surface-subtle:#f3f4f7;--surface-strong:#e9ebf1;--ink:#0e1512;--ink-2:#38414f;--muted:#55605c;--muted-2:#6b7488;--border:#e5e7ee;--border-strong:#cdd2dd;--signal:#137a46;--signal-bright:#15854f;--signal-soft:#e1f4ea;--on-signal:#ffffff;--danger:#c64146;--danger-soft:#fae8e9;--font-sans:"Instrument Sans","Instrument Sans Variable",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--font-mono:"IBM Plex Mono",ui-monospace,Menlo,monospace}
:root[data-theme="dark"]{--canvas:#0b100d;--surface:#101613;--surface-subtle:#1a221d;--surface-strong:#232d27;--ink:#e7efe9;--ink-2:#b6c6bd;--muted:#a0b1a6;--muted-2:#7b8b80;--border:#242e28;--border-strong:#3a463e;--signal:#3ecf8e;--signal-bright:#5ce0a5;--signal-soft:#0e241a;--on-signal:#06251a;--danger:#f07277;--danger-soft:#2d1416}
*{box-sizing:border-box}
html{background:var(--canvas)}
body{margin:0;min-height:100vh;background:radial-gradient(900px 420px at 80% -10%,rgba(19,122,70,0.06),transparent 60%),var(--canvas);color:var(--ink);font-family:var(--font-sans);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;letter-spacing:-0.01em}
.shell{min-height:100vh;display:grid;grid-template-rows:auto 1fr}
.top{height:60px;display:flex;align-items:center;justify-content:space-between;padding:0 clamp(20px,5vw,56px);border-bottom:1px solid var(--border)}
.brand{color:inherit;text-decoration:none;font-weight:600;font-size:15px;letter-spacing:-0.02em;display:inline-flex;align-items:center;gap:10px}
.brand b{width:26px;height:26px;border-radius:6px;background:var(--signal);color:var(--on-signal);display:grid;place-items:center;font-size:14px;font-weight:600;line-height:1}
.back{display:inline-flex;align-items:center;min-height:28px;color:var(--muted);text-decoration:none;font-size:13px;transition:color .18s}
.back:hover{color:var(--ink)}
.main{display:grid;place-items:start center;padding:clamp(40px,9vw,88px) 20px}
.card{width:min(100%,420px);border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:0 1px 2px rgba(10,16,32,.04),0 12px 32px -22px rgba(10,16,32,.2)}
.content{padding:34px}
.eyebrow{margin:0 0 14px;font-family:var(--font-mono);font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:var(--signal)}
h1{margin:0;color:var(--ink);font-size:24px;line-height:1.15;letter-spacing:-.03em;font-weight:600}
p{margin:10px 0 0;color:var(--muted);font-size:14px;line-height:1.6}
.destination{color:var(--ink)}
.form{display:grid;gap:16px;margin-top:26px}
.field{display:grid;gap:7px}
label{color:var(--ink);font-size:13px;font-weight:550}
input{width:100%;height:46px;border-radius:10px;background:var(--surface);border:1px solid var(--border-strong);color:var(--ink);padding:0 16px;font-size:14px;outline:0;transition:border-color .15s,background .15s,box-shadow .15s}
input::placeholder{color:var(--muted-2)}
input:focus{border-color:var(--signal);box-shadow:0 0 0 3px var(--signal-soft)}
.code{font-size:18px;letter-spacing:.2em;text-align:center;font-family:var(--font-mono)}
.button{height:46px;border:none;border-radius:10px;background:var(--signal);color:var(--on-signal);font-weight:600;font-size:14px;cursor:pointer;transition:background .15s,transform .1s}
.button:hover{background:var(--signal-bright)}
.button:active{transform:scale(.98)}
.error{margin:16px 0 0;border-radius:10px;background:var(--danger-soft);color:var(--danger);padding:10px 12px;font-size:13px}
.secondary{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-top:22px;padding-top:16px;border-top:1px solid var(--border)}
.linkButton{border:0;background:transparent;color:var(--muted);padding:0;font-size:13px;cursor:pointer;text-decoration:none;transition:color .15s}
.linkButton:hover{color:var(--signal)}
.security{color:var(--muted-2);font-size:12px;margin-top:22px}
.hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(max-width:520px){.top{padding:0 16px}.main{padding:32px 14px}.content{padding:24px 20px}.secondary{flex-direction:column;align-items:flex-start}}
`;

function LoginDocument({ state = "email", email = "", error = "", returnTo = "/dashboard", unavailable = false }: LoginViewOptions) {
  const codeState = state === "code";
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>Sign in — agent-404</title>
        <meta name="description" content="Sign in to the agent-404 dashboard." />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Instrument+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
        <style>{styles}</style>
      </head>
      <body>
        <div className="shell">
          <header className="top">
            <a className="brand" href="/" aria-label="agent-404 home"><b>↳</b> agent-404</a>
            <a className="back" href="/">Back to home</a>
          </header>
          <main className="main">
            <section className="card" aria-labelledby="login-title">
              <div className="content">
                <p className="eyebrow">{unavailable ? "Unavailable" : codeState ? "Verification" : "Sign in"}</p>
                <h1 id="login-title">{unavailable ? "Sign-in unavailable" : codeState ? "Check your inbox" : "Sign in"}</h1>
                <p>{unavailable
                  ? "Authentication is not configured for this deployment."
                  : codeState
                    ? <>We sent a code to <span className="destination">{email}</span>. Enter it to continue.</>
                    : "We’ll email a short-lived code. No password required."}</p>
                {error ? <div className="error" role="alert">{error}</div> : null}
                {!unavailable && !codeState ? (
                  <form className="form" method="post" action="/auth/login/code">
                    <input type="hidden" name="return_to" defaultValue={returnTo} />
                    <div className="field">
                      <label htmlFor="email">Email address</label>
                      <input id="email" name="email" type="email" autoComplete="email" inputMode="email" defaultValue={email || undefined} placeholder="you@company.com" required autoFocus />
                    </div>
                    <button className="button" type="submit">Send sign-in code</button>
                  </form>
                ) : null}
                {!unavailable && codeState ? (
                  <>
                    <form className="form" method="post" action="/auth/login/verify">
                      <input type="hidden" name="email" defaultValue={email} />
                      <input type="hidden" name="return_to" defaultValue={returnTo} />
                      <div className="field">
                        <label htmlFor="code">One-time code</label>
                        <input className="code" id="code" name="code" type="text" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]{4,10}" maxLength={8} required autoFocus aria-describedby="code-help" />
                        <span className="hidden" id="code-help">Enter the digits from your sign-in email.</span>
                      </div>
                      <button className="button" type="submit">Continue</button>
                    </form>
                    <div className="secondary">
                      <form method="post" action="/auth/login/resend">
                        <input type="hidden" name="email" defaultValue={email} />
                        <input type="hidden" name="return_to" defaultValue={returnTo} />
                        <button className="linkButton" type="submit">Send another code</button>
                      </form>
                      <a className="linkButton" href={`/auth/login?return_to=${encodeURIComponent(returnTo)}`}>Use another email</a>
                    </div>
                  </>
                ) : null}
                <p className="security">14-day idle session · 30-day absolute limit</p>
              </div>
            </section>
          </main>
        </div>
      </body>
    </html>
  );
}

export function renderLoginPage(options: LoginViewOptions): string {
  return `<!doctype html>${renderToStaticMarkup(<LoginDocument {...options} />)}`;
}
