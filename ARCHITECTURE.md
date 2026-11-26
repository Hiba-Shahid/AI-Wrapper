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
  end

  DB[("SQLite<br/>users · wrapper keys · provider credentials<br/>provider status · request count")]
  Key --> DB
  SaveOR --> DB
  SaveCF --> DB

  subgraph REQUEST["2. Send a request"]
    Playground["Playground<br/>session cookie"]
    External["External app<br/>Bearer wrapper API key"]
    Auth["Backend verifies session or API key"]
    Chat["POST /api/chat/completions<br/>messages; model optional"]
    Route{"Successful OpenRouter<br/>requests below 50?"}
    OpenRouter["OpenRouter<br/>requested free model"]
    Cloudflare["Cloudflare Workers AI<br/>configured default model"]
    Response["Return JSON response"]
    Playground --> Auth
    External --> Auth
    Auth --> Chat
    Chat --> Route
    Route -->|"Yes"| OpenRouter
    Route -->|"No"| Cloudflare
    OpenRouter --> Response
    Cloudflare --> Response
  end

  Auth <-->|"Validate key hash / load user"| DB
  Chat <-->|"Read user credentials and request count"| DB
```

Google sign-in provisions the wrapper API key and returns the user to Providers, where OpenRouter and Cloudflare are linked separately. Provider credentials are encrypted and stored against that user's ID.

The caller sends messages to the wrapper; `model` is optional, and the wrapper selects an available free OpenRouter model when omitted. Routing follows successful OpenRouter request count, not provider failure: the first 50 successful chat requests use OpenRouter; later requests use Cloudflare. Failed OpenRouter requests do not increment the count and return an error. `GET /api/models` uses the same session-or-Bearer authentication.
