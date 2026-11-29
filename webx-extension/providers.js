/* Webx Provider Abstraction (thin MV3 mirror of webx/providers/).
 * Local-only by default; cloud adapters require explicit opt-in and never
 * receive sensitive/tainted data unless approved for the run.
 */
(function (root) {
  "use strict";

  class ProviderRouter {
    constructor({ settings = {}, emit = null } = {}) {
      this.settings = settings;
      this.emit = typeof emit === "function" ? emit : () => {};
      this.receipts = [];
    }

    cloudAllowed({ sensitive = false, userApprovedCloud = false } = {}) {
      const allowCloud = Boolean(this.settings.allowCloud);
      if (!allowCloud && !userApprovedCloud) return false;
      if (sensitive && !userApprovedCloud) return false;
      return true;
    }

    record({ capability, provider, model = "", latencyMs = 0, bytesIn = 0, bytesOut = 0, scope = "local", ok = true, detail = "" }) {
      const entry = { capability, provider, model, latency_ms: latencyMs, bytes_in: bytesIn, bytes_out: bytesOut, scope, ok, detail };
      this.receipts.push(entry);
      this.emit("Provider", `${capability}:${provider} (${scope})`, { data: entry });
      return entry;
    }

    async generateStructured(messages, jsonSchema, { maxTokens = 160, timeoutMs = 15000, sensitive = false, userApprovedCloud = false } = {}) {
      const bytesIn = JSON.stringify(messages || []).length;
      const allowCloud = this.cloudAllowed({ sensitive, userApprovedCloud });
      const ollamaUrl = (this.settings.ollamaBaseUrl || "http://localhost:11434").replace(/\/+$/, "");
      const ollamaModel = this.settings.ollamaModel || "qwen2.5:1.5b";

      const chain = [
        {
          name: "ollama",
          scope: "local",
          model: ollamaModel,
          run: async () => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            try {
              const res = await fetch(`${ollamaUrl}/api/chat`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  model: ollamaModel,
                  messages,
                  stream: false,
                  format: jsonSchema,
                  options: { num_ctx: 2048, num_predict: maxTokens, temperature: 0 },
                }),
                signal: ctrl.signal,
              });
              if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
              const data = await res.json();
              const raw = (data.message && data.message.content) || "{}";
              return JSON.parse(raw);
            } finally {
              clearTimeout(timer);
            }
          },
        },
      ];

      if (allowCloud && this.settings.openAiApiKey) {
        chain.push({
          name: "openai",
          scope: "cloud",
          model: "gpt-4o-mini",
          run: async () => {
            const res = await fetch("https://api.openai.com/v1/chat/completions", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${this.settings.openAiApiKey}`,
              },
              body: JSON.stringify({
                model: "gpt-4o-mini",
                temperature: 0,
                max_tokens: maxTokens,
                response_format: { type: "json_object" },
                messages,
              }),
            });
            if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
            const data = await res.json();
            return JSON.parse(data.choices[0].message.content);
          },
        });
      }

      for (const adapter of chain) {
        const t0 = Date.now();
        try {
          const out = await adapter.run();
          this.record({
            capability: "llm",
            provider: adapter.name,
            model: adapter.model,
            latencyMs: Date.now() - t0,
            bytesIn,
            bytesOut: JSON.stringify(out).length,
            scope: adapter.scope,
            ok: true,
          });
          return out;
        } catch (err) {
          this.record({
            capability: "llm",
            provider: adapter.name,
            model: adapter.model,
            latencyMs: Date.now() - t0,
            bytesIn,
            bytesOut: 0,
            scope: adapter.scope,
            ok: false,
            detail: String(err && err.message || err).slice(0, 120),
          });
        }
      }
      return null;
    }
  }

  root.WebxProviders = { ProviderRouter };
})(typeof self !== "undefined" ? self : window);
