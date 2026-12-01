# AI Wrapper Architecture

```mermaid
flowchart TD
  subgraph SETUP["1. Sign in and link providers"]
    User["User"] --> Google["Sign in with Google"]
    Google --> Account["Backend creates or loads account"]
    Account --> Key["Create wrapper API key<br/>store encrypted and hashed with user ID"]
    Key --> Providers["Providers screen"]
    Providers --> LinkOR["Link OpenRouter"]
    LinkOR --> OAuthOR["OpenRouter OAuth"]
    OAuthOR --> SaveOR["Encrypt and store OpenRouter key<br/>with user ID"]
    Providers --> LinkCF["Link Cloudflare"]
    LinkCF --> OAuthCF["Cloudflare OAuth<br/>select account if needed"]
    OAuthCF --> SaveCF["Encrypt and store Cloudflare token<br/>and account ID with user ID"]
    Providers --> LinkPuter["Sign in to Puter.js"]
    LinkPuter --> SavePuter["Verify Puter token<br/>encrypt and store with user ID"]
  end

  DB[("SQLite<br/>users · wrapper keys · provider credentials<br/>provider status · request count")]
  Key --> DB
  SaveOR --> DB
  SaveCF --> DB
  SavePuter --> DB

  subgraph REQUEST["2. Send a request"]
    Playground["Playground<br/>session cookie"]
    External["External app<br/>Bearer wrapper API key"]
    Auth["Backend verifies session or API key"]
    Chat["POST /api/chat/completions<br/>messages only"]
    Route{"Successful OpenRouter<br/>requests below 50?"}
    OpenRouter["OpenRouter<br/>requested free model"]
    Cloudflare["Cloudflare Workers AI<br/>configured default model"]
    Puter["Puter.js<br/>linked user's account"]
    Response["Return JSON response"]
    Error["Return request error"]
    Playground --> Auth
    External --> Auth
    Auth --> Chat
    Chat --> Route
    Route -->|"Yes"| OpenRouter
    Route -->|"No"| Cloudflare
    OpenRouter --> Response
    OpenRouter -->|"error or empty content"| Cloudflare
    Cloudflare --> Response
    Cloudflare -->|"error or empty content"| Puter
    Puter --> Response
    Puter -->|"error or empty content"| Error
  end

  Auth <-->|"Validate key hash / load user"| DB
  Chat <-->|"Read user credentials and request count"| DB
```

Google sign-in provisions the wrapper API key and returns the user to Providers, where OpenRouter, Cloudflare, and Puter are linked separately. Provider credentials are encrypted and stored against that user's ID. The Puter account is authenticated in the browser; its token is verified by the server before being encrypted and stored.

The caller sends messages only. The wrapper selects the model and route on the server; model and provider overrides are rejected, and the response exposes only generated content. The first 50 successful chat requests use OpenRouter; later requests start with Cloudflare. A provider succeeds only when it returns non-empty assistant content. Any provider error or empty response falls through to the next linked provider in order: OpenRouter, Cloudflare, then Puter. If all linked providers fail, the wrapper returns an error. Failed requests do not increment the OpenRouter success count. Puter requests use its default model and the linked user's account.
