import openNextWorker from "./.open-next/worker.js";

export default {
	fetch(request, env, ctx) {
		// Next sees an unencrypted synthetic Node socket behind OpenNext. Pass the
		// actual Worker URL, not client-supplied forwarding headers, to Next.
		const url = new URL(request.url);
		const headers = new Headers(request.headers);
		headers.set("x-forwarded-host", url.host);
		headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
		headers.set("x-forwarded-port", url.port || (url.protocol === "https:" ? "443" : "80"));
		return openNextWorker.fetch(new Request(request, { headers }), env, ctx);
	},
};
