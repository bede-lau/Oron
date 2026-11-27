/** Official, credential-free public repository metadata for registered GitHub URLs. */
export function publicApiReaders(request = fetch) {
  return new Map([["https://github.com", async (url, signal) => {
    const repo = /^\/([a-zA-Z0-9-]{1,39})\/([a-zA-Z0-9_.-]{1,100})\/?$/.exec(url.pathname);
    if (!repo) throw new Error("This GitHub address is outside the public repository reader");
    const endpoint = new URL(`/repos/${repo[1]}/${repo[2]}`, "https://api.github.com");
    const response = await request(endpoint, { signal, redirect: "error",
      headers: { "User-Agent": "OronPublicReader", Accept: "application/vnd.github+json" } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("GitHub rejected the public repository lookup");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > 256 * 1024) throw new Error("GitHub response exceeds size limit");
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks));
    if (data.private !== false || typeof data.full_name !== "string" ||
        data.full_name.toLowerCase() !== `${repo[1]}/${repo[2]}`.toLowerCase()) {
      throw new Error("GitHub did not verify the requested public repository");
    }
    return {
      url: url.href,
      title: data.full_name,
      text: typeof data.description === "string" ? data.description.slice(0, 2048) : "",
    };
  }]]);
}
