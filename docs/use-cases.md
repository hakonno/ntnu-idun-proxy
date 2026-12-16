# Beyond Coding Agents: Python, RAG, OCR & Prototypes

`ntnu-idun-proxy` forwards all `/v1/*` paths to `https://llm.hpc.ntnu.no`, so any OpenAI-compatible SDK or script works through `http://127.0.0.1:18443/v1`.

## NTNU Guidelines & Limits
- **Stability:** NTNU notes that DEMO models can be updated or removed without notice. It is a shared university cluster, so plan for downtime and do not build production services on it (our advice, not an NTNU rule).
- **Personal key:** Never share your key or commit it to git.
- **Request limit:** [NTNU](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/) currently allows **10 simultaneous requests per API key** and may adjust this with load. A session can issue multiple requests. Count traffic across all clients, devices and batch jobs.
- **Agent guidance:** Use **1–8 interactive sessions** as needed. Add subagents only when useful, for example for parallel tasks, broad research or large code reviews. Keep an upper bound of **10 concurrent IDUN subagents** and reduce that number whenever needed to stay within the request limit.
- **Data privacy:** Per [NTNU's IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/), inference runs locally on IDUN and API calls are not stored; personal or protected data (internal/yellow or confidential/red, e.g. unpublished research data or exam material) still requires approval under [NTNU's AI policy](https://i.ntnu.no/wiki/-/wiki/English/Use%20of%20ICT%20tools%20with%20generative%20artificial%20intelligence%20at%20NTNU%20-%20policy).

## Quick Recipes & Official References

### 1. Python / Jupyter ([OpenAI Python SDK](https://github.com/openai/openai-python))
Point the standard SDK to your local proxy:
```python
import os
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:18443/v1", api_key=os.environ["IDUN_API_KEY"])
res = client.chat.completions.create(
    model="Inferact/GLM-5.3-NVFP4",  # run `node idun-proxy.mjs models` for live IDs
    messages=[{"role": "user", "content": "Explain PCA in 3 bullets."}],
)
print(res.choices[0].message.content)
```

### 2. RAG / Embeddings, PDF OCR & Structured Classification
All specialized IDUN endpoints work through `http://127.0.0.1:18443/v1` — replace `https://llm.hpc.ntnu.no` with `http://127.0.0.1:18443` in the official examples:
- **Embeddings (RAG):** `POST /v1/embeddings` with `Qwen/Qwen3-Embedding-8B` — see [OpenAI Embeddings API docs](https://platform.openai.com/docs/api-reference/embeddings) and [NTNU IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/).
- **PDF / Image OCR (DEMO):** `zai-org/GLM-OCR` (use a high client timeout for large PDFs) — see [NTNU IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/).
- **Structured Classification (DEMO):** `Cloudflare/clef-flash` via `POST /v1/systemone` — see [NTNU IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/).
- **Batch scripts:** Use at most **8** concurrent requests, leave room for other clients, use `*-instant` models when reasoning is not needed, and add exponential backoff on HTTP 429/503.
