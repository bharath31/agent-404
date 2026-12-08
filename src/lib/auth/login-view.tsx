import React from "react";
import { renderToStaticMarkup } from "react-dom/server.edge";

export type LoginViewOptions = {
  state?: "email" | "code";
  email?: string;
  error?: string;
  returnTo?: string;
  unavailable?: boolean;
};

const styles = String.raw`
*{box-sizing:border-box}html{color-scheme:light dark}body{margin:0;min-height:100vh;background:#ffffff;color:#0a0a0a;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;letter-spacing:-0.01em}.shell{min-height:100vh;display:grid;grid-template-rows:auto 1fr}.top{height:60px;display:flex;align-items:center;justify-content:space-between;padding:0 24px;background:#fff}.brand{color:inherit;text-decoration:none;font-weight:600;font-size:14px;letter-spacing:-0.02em;display:inline-flex;align-items:center;gap:8px}.brand b{width:28px;height:28px;border-radius:6px;background:#0a0a0a;color:#fff;display:grid;place-items:center;font-size:11px}.back{color:#666;text-decoration:none;font-size:13px}.back:hover{color:#0a0a0a}.main{display:grid;place-items:start center;padding:56px 20px}.card{width:min(100%,420px);border-radius:16px;background:#fff;border:1px solid #eaeaea}.content{padding:32px}.eyebrow{margin:0 0 12px;color:#666;font-size:12px;font-weight:500}h1{margin:0;color:#0a0a0a;font-size:22px;line-height:1.2;letter-spacing:-0.03em;font-weight:600}p{margin:8px 0 0;color:#666;font-size:14px;line-height:1.6}.destination{color:#0a0a0a}.form{display:grid;gap:14px;margin-top:24px}.field{display:grid;gap:6px}label{color:#0a0a0a;font-size:13px;font-weight:500}input{width:100%;height:44px;border-radius:999px;background:#f5f5f5;border:none;color:#0a0a0a;padding:0 16px;font-size:14px;outline:0}input::placeholder{color:#999}input:focus{box-shadow:inset 0 0 0 1px #0a0a0a;background:#fff}.code{font-size:18px;letter-spacing:0.2em;text-align:center}.button{height:44px;border:none;border-radius:999px;background:#0a0a0a;color:#fff;font-weight:550;font-size:14px;cursor:pointer}.button:hover{background:#1c1c1c}.button:active{transform:scale(0.97)}.error{margin:16px 0 0;border-radius:8px;background:#fef2f2;color:#b91c1c;padding:10px 12px;font-size:13px}.secondary{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-top:20px;padding-top:16px;background:#fafafa;border-radius:8px;padding:14px 14px 0 14px;padding-top:14px}.linkButton{border:0;background:transparent;color:#666;padding:0;font-size:13px;cursor:pointer;text-decoration:none}.linkButton:hover{color:#0a0a0a}.security{color:#999;font-size:11px;margin-top:18px}.hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}@media(max-width:520px){.top{padding:0 16px}.main{padding:32px 14px}.content{padding:24px 20px}.secondary{flex-direction:column;align-items:flex-start}}@media(prefers-color-scheme:dark){body{background:#000;color:#ededed}.top{background:#0a0a0a}.brand{color:#fafafa}.card{background:#111111;border-color:#222}.back,p{color:#a3a3a3}.back:hover,.linkButton:hover{color:#ededed}label{color:#ededed}input{background:#1c1c1c;color:#fafafa}input:focus{box-shadow:inset 0 0 0 1px #fafafa;background:#000}.button{background:#fafafa;color:#111}.button:hover{background:#fff}.error{background:#1c1111;color:#ffb4ab}.secondary{background:#0a0a0a}.linkButton{color:#a3a3a3}}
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
        <style>{styles}</style>
      </head>
      <body>
        <div className="shell">
          <header className="top">
            <a className="brand" href="/" aria-label="agent-404 home"><b>404</b> agent-404</a>
            <a className="back" href="/">Back to home</a>
          </header>
          <main className="main">
            <section className="card" aria-labelledby="login-title">
              <div className="content">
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
