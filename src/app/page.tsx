"use client";

import { Children, isValidElement, useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import Image from "next/image";
import Script from "next/script";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  image?: string;
  imageNote?: string;
  error?: boolean;
  retry?: {
    prompt: string;
    image?: { name: string; dataUrl: string };
    userMessageId: string;
    conversationId?: string;
  };
};

type ConversationSummary = {
  conversationId: string;
  title?: string;
  lastActivity: string;
  turnCount: number;
  totalTokens: number;
  model?: string;
};

type SavedTurn = {
  requestId: string;
  conversationId?: string;
  request?: { prompt?: string; images?: unknown[] };
  response?: { reply?: string };
  error?: { message?: string };
  status: string;
  tokenUsage?: { totalTokens?: number };
  resolvedModel?: string;
  createdAt?: string;
};

type WorkspaceFile = { id: string; name: string; content: string };
type WorkspaceMode = "preview" | "edit";

type StreamEvent =
  | { type: "start"; requestId: string; conversationId: string }
  | { type: "delta"; text: string }
  | { type: "done"; requestId: string; conversationId: string; model: string; usage: { totalTokens: number } }
  | { type: "error"; message: string };

type CompleteResult = {
  reply?: string;
  model?: string;
  conversationId?: string;
  usage?: { totalTokens?: number };
};

type SignedInUser = { sub: string; email: string; name?: string; picture?: string };
type GoogleCredentialResponse = { credential: string };
type GoogleIdentityApi = {
  accounts: {
    id: {
      initialize(options: { client_id: string; callback: (response: GoogleCredentialResponse) => void }): void;
      renderButton(element: HTMLElement, options: { theme: "filled_black" | "outline"; size: "large"; shape: "pill"; text: "signin_with"; width: number }): void;
    };
  };
};

declare global {
  interface Window { google?: GoogleIdentityApi }
}

const starterPrompts = [
  "Summarize the main ideas in a clear way",
  "Explain a difficult topic with a simple example",
  "Help me think through a problem step by step",
];
const activeConversationKey = "chat-ui:active-conversation";

function plainJavaScriptResponse(content: string) {
  const source = content.trim();
  const firstLine = source.split("\n", 1)[0].trim();
  return source.includes("\n") && /^(?:#!|\/\/|\/\*|import\b|export\b|const\b|let\b|var\b|async\s+function\b|function\b|class\b|console\.)/.test(firstLine);
}

function CodeViewer({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = useState(false);
  const lines = code.replace(/\n$/, "").split("\n");
  const label = /^(js|jsx|javascript|mjs|cjs)$/i.test(language) ? "JavaScript" : language || "Code";

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="response-code-viewer" aria-label={`${label} code` }>
      <header className="response-code-toolbar"><span><i />{label}</span></header>
      <pre className="response-code"><code>{lines.map((line, index) => <span className="response-code-line" key={index}>{line || " "}</span>)}</code></pre>
      <footer className="response-code-footer"><button type="button" onClick={() => void copyCode()}>{copied ? "Copied ✓" : "Copy code"}</button></footer>
    </section>
  );
}

async function loadKnownConversations(): Promise<ConversationSummary[]> {
  const response = await fetch("/api/chat/history", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load conversation history.");
  const envelope = await response.json() as { data?: unknown };
  return Array.isArray(envelope.data) ? envelope.data as ConversationSummary[] : [];
}

async function loadConversationTurns(conversationId: string, signal?: AbortSignal): Promise<SavedTurn[]> {
  const response = await fetch(`/api/chat/history?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not load this conversation.");
  const envelope = await response.json() as { data?: unknown };
  return Array.isArray(envelope.data) ? envelope.data as SavedTurn[] : [];
}

function savedTurnsToMessages(turns: SavedTurn[]): Message[] {
  return turns.flatMap((turn) => {
    const prompt = turn.request?.prompt ?? "";
    const imageCount = turn.request?.images?.length ?? 0;
    const user: Message = {
      id: `${turn.requestId}-user`,
      role: "user",
      content: prompt || (imageCount ? "What is in this image?" : ""),
      imageNote: imageCount ? `${imageCount} image attachment${imageCount === 1 ? "" : "s"}` : undefined,
    };
    const answer: Message = {
      id: `${turn.requestId}-assistant`,
      role: "assistant",
      content: turn.response?.reply ?? turn.error?.message ?? "Request did not complete.",
      error: turn.status === "failed",
    };
    return [user, answer];
  });
}

export default function Home() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [auth, setAuth] = useState<{ user: SignedInUser } | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<{ name: string; dataUrl: string } | null>(null);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState(false);
  const [useTools, setUseTools] = useState(false);
  const [usageLabel, setUsageLabel] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("preview");
  const controllerRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const workspaceFileRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const googleButtonRef = useRef<HTMLDivElement | null>(null);
  const googleInitializedRef = useRef(false);
  const signInCallbackRef = useRef<(credential: string) => void>(() => undefined);

  useEffect(() => {
    Promise.resolve().then(() => {
      const savedTheme = localStorage.getItem("ozzy-theme");
      if (savedTheme === "light") {
        document.documentElement.dataset.theme = "light";
        setTheme("light");
      }
    });
  }, []);

  function toggleTheme() {
    const nextTheme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem("ozzy-theme", nextTheme);
    setTheme(nextTheme);
  }

  const signInWithGoogle = useCallback(async (credential: string) => {
    setAuthLoading(true);
    setAuthError("");
    try {
      const response = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential }),
      });
      const result = await response.json() as { data?: SignedInUser; message?: string };
      if (!response.ok || !result.data?.sub || !result.data.email) {
        throw new Error(result.message || "Google sign-in could not be verified.");
      }
      setAuth({ user: result.data });
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Google sign-in failed.");
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    signInCallbackRef.current = (credential) => { void signInWithGoogle(credential); };
  }, [signInWithGoogle]);

  useEffect(() => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    const google = window.google;
    const button = googleButtonRef.current;
    if (auth || !googleReady || !clientId || !google || !button) return;
    if (!googleInitializedRef.current) {
      google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => signInCallbackRef.current(response.credential),
      });
      googleInitializedRef.current = true;
    }
    button.replaceChildren();
    google.accounts.id.renderButton(button, {
      theme: theme === "dark" ? "filled_black" : "outline",
      size: "large",
      shape: "pill",
      text: "signin_with",
      width: Math.min(300, Math.max(220, button.clientWidth)),
    });
  }, [auth, googleReady, theme]);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session", { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<{ data?: SignedInUser }> : null)
      .then((result) => {
        if (active && result?.data?.sub && result.data.email) setAuth({ user: result.data });
      })
      .catch(() => undefined)
      .finally(() => { if (active) setAuthChecked(true); });
    return () => { active = false; };
  }, []);

  const refreshConversations = useCallback(async () => {
    if (!auth) return;
    try {
      setConversations(await loadKnownConversations());
    } catch {
      // The chat can still be used when Mongo history is unavailable.
    }
  }, [auth]);

  function rememberConversation(id: string) {
    try {
      localStorage.setItem(activeConversationKey, id);
    } catch {
      // Server-side chat history remains available if browser storage is disabled.
    }
  }

  useEffect(() => {
    function onShortcut(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        controllerRef.current?.abort();
        controllerRef.current = null;
        setMessages([]);
        setInput("");
        setImage(null);
        setConversationId(undefined);
        setUsageLabel("");
        setNotice("");
        setIsLoading(false);
        try { localStorage.removeItem(activeConversationKey); } catch { /* Browser storage may be unavailable. */ }
      }
    }
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  function updateMessage(id: string, update: (message: Message) => Message) {
    setMessages((current) => current.map((message) => message.id === id ? update(message) : message));
  }

  function retryMessage(message: Message) {
    const retry = message.retry;
    if (!retry || isLoading) return;
    setMessages((current) => current.filter((item) => item.id !== message.id && item.id !== retry.userMessageId));
    setInput(retry.prompt);
    setImage(retry.image ?? null);
    setConversationId(retry.conversationId);
    setNotice("");
    if (retry.conversationId) rememberConversation(retry.conversationId);
    else {
      try { localStorage.removeItem(activeConversationKey); } catch { /* Browser storage may be unavailable. */ }
    }
    requestAnimationFrame(() => composerFormRef.current?.requestSubmit());
  }

  function resetChat() {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setMessages([]);
    setInput("");
    setImage(null);
    setConversationId(undefined);
    setUsageLabel("");
    setNotice("");
    setIsLoading(false);
    setMobileNavOpen(false);
    try { localStorage.removeItem(activeConversationKey); } catch { /* Browser storage may be unavailable. */ }
  }

  async function openConversation(thread: ConversationSummary) {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setIsLoading(false);
    setNotice("");
    try {
      const response = await fetch(
        `/api/chat/history?conversationId=${encodeURIComponent(thread.conversationId)}`,
        { cache: "no-store" },
      );
      if (response.status === 401) {
        setAuth(null);
        throw new Error("Your Google sign-in expired. Sign in again to continue.");
      }
      if (!response.ok) throw new Error("Could not load this conversation.");
      const envelope = await response.json() as { data?: SavedTurn[] };
      const turns = Array.isArray(envelope.data) ? envelope.data : [];
      setConversationId(thread.conversationId);
      rememberConversation(thread.conversationId);
      setMobileNavOpen(false);
      setMessages(savedTurnsToMessages(turns));
      setUsageLabel(`${thread.turnCount} turn${thread.turnCount === 1 ? "" : "s"} · ${thread.totalTokens.toLocaleString()} tokens`);
      setInput("");
      setImage(null);
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load this conversation.");
    }
  }

  useEffect(() => {
    if (!auth) {
      Promise.resolve().then(() => setConversations([]));
      return;
    }
    let active = true;
    loadKnownConversations().then(async (threads) => {
      if (!active) return;
      setConversations(threads);
      const savedId = localStorage.getItem(activeConversationKey);
      const savedThread = threads.find((thread) => thread.conversationId === savedId);
      if (!savedThread) return;
      try {
        const turns = await loadConversationTurns(savedThread.conversationId);
        if (!active) return;
        setConversationId(savedThread.conversationId);
        setMessages(savedTurnsToMessages(turns));
        setUsageLabel(`${savedThread.turnCount} turn${savedThread.turnCount === 1 ? "" : "s"} · ${savedThread.totalTokens.toLocaleString()} tokens`);
        requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" }));
      } catch {
        localStorage.removeItem(activeConversationKey);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [auth]);

  async function loadWorkspaceFiles(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = "";
    for (const file of chosen) {
      if (file.size > 1024 * 1024) {
        setNotice(`${file.name} is larger than the 1 MB workspace limit.`);
        continue;
      }
      const content = await file.text();
      const entry = { id: crypto.randomUUID(), name: file.name, content };
      setWorkspaceFiles((current) => [...current, entry]);
      setSelectedFileId(entry.id);
      setWorkspaceMode("preview");
      setNotice("");
    }
  }

  function createWorkspaceFile() {
    const file = {
      id: crypto.randomUUID(),
      name: "Untitled.md",
      content: "# New document\n\nStart writing here.",
    };
    setWorkspaceFiles((current) => [...current, file]);
    setSelectedFileId(file.id);
    setWorkspaceMode("edit");
    setWorkspaceOpen(true);
  }

  function updateWorkspaceFile(content: string) {
    if (!selectedFileId) return;
    setWorkspaceFiles((current) => current.map((file) =>
      file.id === selectedFileId ? { ...file, content } : file,
    ));
  }

  function downloadWorkspaceFile() {
    const file = workspaceFiles.find((item) => item.id === selectedFileId);
    if (!file) return;
    const url = URL.createObjectURL(new Blob([file.content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  }

  function addWorkspaceFileToChat() {
    const file = workspaceFiles.find((item) => item.id === selectedFileId);
    if (!file) return;
    setInput((current) => `${current}${current ? "\n\n" : ""}File: ${file.name}\n\n${file.content}`);
    setWorkspaceOpen(false);
    textareaRef.current?.focus();
  }

  async function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!new Set(["image/png", "image/jpeg", "image/webp"]).has(file.type)) {
      setNotice("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setNotice("Images must be 8 MB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImage({ name: file.name, dataUrl: reader.result });
        setNotice("");
      }
    };
    reader.onerror = () => setNotice("Could not read that image. Try another file.");
    reader.readAsDataURL(file);
  }

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    const prompt = input.trim();
    if ((!prompt && !image) || isLoading) return;

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: "user",
      content: prompt || "What is in this image?",
      image: image?.dataUrl,
    };
    const assistantId = crypto.randomUUID();
    const imageDataUrl = image?.dataUrl;
    const retryDetails = {
      prompt: userMessage.content,
      ...(image ? { image } : {}),
      userMessageId: userMessage.id,
      ...(conversationId ? { conversationId } : {}),
    };
    setMessages((current) => [...current, userMessage, { id: assistantId, role: "assistant", content: "", retry: retryDetails }]);
    setInput("");
    setImage(null);
    setNotice("");
    setUsageLabel("");
    setIsLoading(true);
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    const controller = new AbortController();
    controllerRef.current = controller;
    let fullReply = "";
    let receivedDone = false;
    let activeRequestId: string | undefined;
    let activeConversationId = conversationId;
    let buffer = "";
    let paintTimer: number | undefined;

    const flushReply = () => {
      if (paintTimer !== undefined) {
        window.clearTimeout(paintTimer);
        paintTimer = undefined;
      }
      updateMessage(assistantId, (message) => ({ ...message, content: fullReply }));
    };
    const scheduleReplyPaint = () => {
      if (paintTimer !== undefined) return;
      paintTimer = window.setTimeout(() => {
        paintTimer = undefined;
        updateMessage(assistantId, (message) => ({ ...message, content: fullReply }));
      }, 50);
    };

    const handleBlock = (block: string) => {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data || data === "[DONE]") return;
      const payload = JSON.parse(data) as StreamEvent;
      if (payload.type === "start") {
        activeRequestId = payload.requestId;
        activeConversationId = payload.conversationId;
        setConversationId(payload.conversationId);
        rememberConversation(payload.conversationId);
      } else if (payload.type === "delta") {
        fullReply += payload.text;
        scheduleReplyPaint();
      } else if (payload.type === "done") {
        receivedDone = true;
        activeConversationId = payload.conversationId;
        setConversationId(payload.conversationId);
        rememberConversation(payload.conversationId);
        setUsageLabel(`${payload.model} · ${payload.usage.totalTokens.toLocaleString()} tokens`);
        flushReply();
      } else if (payload.type === "error") {
        throw new Error(payload.message);
      }
    };

    const consumeStreamChunk = (chunk: string) => {
      buffer += chunk;
      while (true) {
        const separator = /\r?\n\r?\n/.exec(buffer);
        if (!separator || separator.index === undefined) break;
        handleBlock(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
    };

    try {
      const response = await fetch(useTools ? "/api/chat/complete" : "/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          prompt: userMessage.content,
          ...(imageDataUrl ? { images: [imageDataUrl] } : {}),
          ...(conversationId ? { conversationId } : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401) {
          setAuth(null);
          throw new Error("Your Google sign-in expired. Sign in again to continue.");
        }
        const body = await response.text();
        throw new Error(body || `Request failed (${response.status})`);
      }
      if (useTools) {
        const envelope = await response.json() as { data?: CompleteResult } & CompleteResult;
        const result: CompleteResult = envelope.data ?? envelope;
        fullReply = result.reply ?? "";
        updateMessage(assistantId, (message) => ({ ...message, content: fullReply, retry: undefined, error: false }));
        if (result.conversationId) {
          setConversationId(result.conversationId);
          rememberConversation(result.conversationId);
        }
        setUsageLabel(`${result.model ?? "Model"} · ${(result.usage?.totalTokens ?? 0).toLocaleString()} tokens · tools`);
        receivedDone = true;
        return;
      }
      if (!response.body) throw new Error("The server did not return a stream.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeStreamChunk(decoder.decode(value, { stream: true }));
      }
      consumeStreamChunk(decoder.decode());
      if (buffer.trim()) handleBlock(buffer);
      if (!receivedDone) throw new Error("The response stream ended before completion.");
      flushReply();
      updateMessage(assistantId, (message) => ({ ...message, retry: undefined, error: false }));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        flushReply();
        updateMessage(assistantId, (message) => ({ ...message, content: fullReply || "Generation stopped." }));
      } else if (receivedDone) {
        flushReply();
        updateMessage(assistantId, (current) => ({ ...current, content: fullReply, error: false, retry: undefined }));
      } else {
        let recovered = false;
        if (activeRequestId && activeConversationId) {
          try {
            const turns = await loadConversationTurns(activeConversationId, AbortSignal.timeout(10_000));
            const saved = turns.find((turn) => turn.requestId === activeRequestId);
            if (saved?.status === "succeeded" && typeof saved.response?.reply === "string") {
              fullReply = saved.response.reply;
              receivedDone = true;
              setConversationId(activeConversationId);
              rememberConversation(activeConversationId);
              setUsageLabel(`${saved.resolvedModel ?? "Model"} · ${(saved.tokenUsage?.totalTokens ?? 0).toLocaleString()} tokens`);
              flushReply();
              updateMessage(assistantId, (message) => ({ ...message, content: fullReply, retry: undefined, error: false }));
              recovered = true;
            }
          } catch {
            // Keep the failed prompt and offer a one-tap retry when history is offline.
          }
        }
        if (!recovered) {
          const errorMessage = error instanceof Error ? error.message : "Connection interrupted.";
          const connectionDropped = /load failed|network|fetch|connection|interrupted/i.test(errorMessage);
          flushReply();
          updateMessage(assistantId, (current) => ({
            ...current,
            content: fullReply || (connectionDropped
              ? "The connection dropped before Ozzy finished. Your prompt is saved here."
              : errorMessage),
            error: !fullReply,
            retry: { ...retryDetails, ...(activeConversationId ? { conversationId: activeConversationId } : {}) },
          }));
          setNotice(fullReply
            ? "Connection interrupted. Try again to finish the response."
            : connectionDropped
              ? "Connection interrupted. Your prompt is ready to retry."
              : "Ozzy could not finish this response. You can try again.");
        }
      }
    } finally {
      if (paintTimer !== undefined) window.clearTimeout(paintTimer);
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setIsLoading(false);
      }
      void refreshConversations();
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }));
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  }

  async function copyMessage(message: Message) {
    await navigator.clipboard.writeText(message.content);
    setCopiedId(message.id);
    window.setTimeout(() => setCopiedId(null), 1400);
  }

  function signOut() {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setAuth(null);
    setMessages([]);
    setConversationId(undefined);
    setConversations([]);
    setInput("");
    setImage(null);
    setUsageLabel("");
    setNotice("");
    setIsLoading(false);
    void fetch("/api/auth/logout", { method: "POST" });
  }

  const selectedFile = workspaceFiles.find((file) => file.id === selectedFileId);
  const selectedIsMarkdown = !!selectedFile && /\.(md|markdown)$/i.test(selectedFile.name);

  function formatThreadDate(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }

  if (!authChecked) {
    return <main className="auth-screen"><section className="auth-card"><div className="auth-brand"><span className="brand-mark">o</span><span>ozzy<span className="brand-dot">.</span></span></div><p className="auth-loading">Restoring your session…</p></section></main>;
  }

  if (!auth) {
    return (
      <>
        <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onLoad={() => setGoogleReady(true)} />
        <main className="auth-screen">
          <section className="auth-card">
            <div className="auth-brand"><span className="brand-mark">o</span><span>ozzy<span className="brand-dot">.</span></span></div>
            <p className="auth-eyebrow">YOUR PRIVATE AI WORKSPACE</p>
            <h1>Sign in to Ozzy</h1>
            <p className="auth-description">Continue with your Google account to access your chats and assistant.</p>
            {authError && <p className="auth-error" role="alert">{authError}</p>}
            <div className="google-button-area">
              <div ref={googleButtonRef} />
              {authLoading && <span className="auth-loading">Verifying your Google account…</span>}
              {!process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID && <span className="auth-loading">Set NEXT_PUBLIC_GOOGLE_CLIENT_ID to enable Google sign-in.</span>}
            </div>
            <p className="auth-provider-note">Google is the only sign-in method.</p>
          </section>
        </main>
      </>
    );
  }

  return (
    <main className="chat-shell">
      {mobileNavOpen && <button className="mobile-backdrop" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation menu" />}
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <a className="brand" href="#" aria-label="Ozzy home">
          <span className="brand-mark">o</span>
          <span>ozzy<span className="brand-dot">.</span></span>
        </a>
        <button className="new-chat" onClick={resetChat}>
          <span className="plus-icon">＋</span> New chat
          <span className="shortcut">⌘ K</span>
        </button>
        <div className="side-label">WORKSPACE</div>
        <div className="side-item side-item-active"><span className="side-glyph">◈</span> Assistant <span className="active-dot" /></div>
        <div className="side-label recent-label">RECENT</div>
        <div className="history-list">
          {conversations.length === 0 ? (
            <div className="empty-history">Your conversations will<br />appear here.</div>
          ) : conversations.map((thread) => (
            <button
              key={thread.conversationId}
              className={`history-item ${conversationId === thread.conversationId ? "history-item-active" : ""}`}
              onClick={() => void openConversation(thread)}
              title={thread.title || "Chat thread"}
            >
              <span className="history-item-icon">◷</span>
              <span className="history-item-copy"><strong>{thread.title?.trim() || "New conversation"}</strong><small>{formatThreadDate(thread.lastActivity)} · {thread.turnCount} turn{thread.turnCount === 1 ? "" : "s"}</small></span>
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <div className="connection-indicator"><span /> Streaming API</div>
          <div className="profile-card">
            {auth.user.picture ? <Image className="avatar profile-picture" src={auth.user.picture} alt="" width={29} height={29} unoptimized /> : <div className="avatar">{(auth.user.name || auth.user.email).slice(0, 1).toUpperCase()}</div>}
            <div><strong>{auth.user.name || "Google account"}</strong><small>{auth.user.email}</small></div>
            <button className="profile-menu sign-out-button" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </aside>

      <section className="main-panel">
        <header className="topbar">
          <div className="topbar-start"><button className="mobile-menu" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation menu">☰</button><div className="breadcrumb"><span>Workspace</span><span className="breadcrumb-separator">/</span><strong>Assistant</strong></div></div>
          <div className="topbar-right"><span className="live-pill"><span /> LIVE</span><button className="theme-toggle" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}><span className="theme-toggle-wide">{theme === "dark" ? "☼ Light" : "☾ Dark"}</span><span className="theme-toggle-compact">{theme === "dark" ? "☼" : "☾"}</span></button><button className={`workspace-toggle ${workspaceOpen ? "workspace-toggle-active" : ""}`} onClick={() => setWorkspaceOpen((open) => !open)}><span>▤</span><span className="workspace-label">Files & editor</span></button></div>
        </header>

        <div className="conversation" aria-live="polite">
          {messages.length === 0 ? (
            <div className="welcome">
              <div className="welcome-orb"><span>✳</span></div>
              <div className="eyebrow">YOUR OZZY WORKSPACE</div>
              <h1>A clear answer<br />starts with a good question.</h1>
              <p>Ask anything, explore an idea, or drop in an image to get started.</p>
              <div className="suggestions">
                {starterPrompts.map((prompt, index) => (
                  <button key={prompt} className="suggestion" onClick={() => setInput(prompt)}>
                    <span className={`suggestion-icon suggestion-${index}`}>{["↗", "✳", "⌘"][index]}</span>
                    <span>{prompt}</span><span className="suggestion-arrow">↗</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="message-list">
              {messages.map((message) => (
                <article key={message.id} className={`message-row ${message.role === "user" ? "message-user" : "message-assistant"}`}>
                  {message.role === "assistant" && <div className="message-avatar">✳</div>}
                  <div className="message-column">
                    <div className="message-author">{message.role === "user" ? "You" : "Ozzy"}</div>
                    <div className={`message-bubble ${message.role === "user" ? "user-bubble" : "assistant-bubble"} ${message.error ? "error-bubble" : ""}`}>
                      {message.image && <Image className="message-image" src={message.image} alt="Uploaded attachment" width={360} height={290} unoptimized />}
                      {message.imageNote && <div className="history-image-note">▧ {message.imageNote}</div>}
                      {message.content ? (
                        <div className="message-text">
                          {message.role === "assistant" ? (
                            plainJavaScriptResponse(message.content) ? (
                              <CodeViewer code={message.content} language="javascript" />
                            ) : (
                              <ReactMarkdown
                                remarkPlugins={[remarkGfm]}
                                components={{
                                  pre: ({ children }) => {
                                    const codeElement = Children.toArray(children).find(isValidElement);
                                    const codeProps = codeElement?.props as { className?: string; children?: ReactNode } | undefined;
                                    const language = codeProps?.className?.match(/language-([\w+-]+)/)?.[1] ?? "code";
                                    const code = String(codeProps?.children ?? "");
                                    return <CodeViewer code={code} language={language} />;
                                  },
                                  a: ({ href, children }) => {
                                    const target = href ?? "";
                                    if (/\.(mp4|webm|ogg|mov)(?:[?#]|$)/i.test(target)) {
                                      return <video className="response-video" src={target} controls preload="metadata" aria-label={String(children)} />;
                                    }
                                    if (/\.(png|jpe?g|gif|webp|svg)(?:[?#]|$)/i.test(target)) {
                                      return <a className="response-image-link" href={target} target="_blank" rel="noreferrer"><Image className="response-image" src={target} width={640} height={420} unoptimized alt={String(children)} /></a>;
                                    }
                                    if (/\.(pdf|docx?|xlsx?|pptx?|zip|csv|json|txt|md|markdown|html?)(?:[?#]|$)/i.test(target)) {
                                      return <a className="response-file-card" href={target} target="_blank" rel="noreferrer"><span className="response-file-icon">FILE</span><span>{children}</span><span className="response-file-open">Open ↗</span></a>;
                                    }
                                    return <a href={target} target="_blank" rel="noreferrer">{children}</a>;
                                  },
                                }}
                              >
                                {message.content}
                              </ReactMarkdown>
                            )
                          ) : message.content}
                        </div>
                      ) : <div className="typing-dots" role="status" aria-label="Ozzy is preparing a response"><span /><span /><span /><span className="typing-label">Ozzy is thinking…</span></div>}
                    </div>
                    {message.role === "assistant" && (message.retry || (message.content && !message.error)) && (
                      <div className="message-actions">
                        {message.content && !message.error && <button onClick={() => void copyMessage(message)}>{copiedId === message.id ? "Copied ✓" : "Copy ↗"}</button>}
                        {message.retry && <button className="retry-action" onClick={() => retryMessage(message)} disabled={isLoading}>↻ Try again</button>}
                      </div>
                    )}
                  </div>
                </article>
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        <footer className="composer-area">
          {notice && <div className="notice">{notice}</div>}
          {usageLabel && <div className="usage-label">Last response · {usageLabel}</div>}
          {image && <div className="attachment-preview"><Image src={image.dataUrl} alt="Selected attachment" width={30} height={30} unoptimized /><span>{image.name}</span><button onClick={() => setImage(null)} aria-label="Remove image">×</button></div>}
          <form ref={composerFormRef} className="composer" onSubmit={sendMessage}>
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                event.target.style.height = "auto";
                event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
              }}
              onKeyDown={handleKeyDown}
              placeholder="Message Ozzy..."
              aria-label="Message"
              disabled={isLoading}
            />
            <div className="composer-tools">
              <div className="composer-left">
                <input ref={fileRef} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseImage} />
                <button type="button" className="attach-button" onClick={() => fileRef.current?.click()} disabled={isLoading} aria-label="Attach an image" title="Attach image">＋</button>
                <button type="button" className={`tool-toggle ${useTools ? "tool-toggle-on" : ""}`} onClick={() => setUseTools((enabled) => !enabled)} disabled={isLoading} title="Calculator, web search, currency and unit tools. Tool calls use complete responses instead of token streaming.">✳ Tools</button>
                <span className="composer-hint">Images up to 8 MB</span>
              </div>
              {isLoading ? (
                <button type="button" className="send-button stop-button" onClick={() => controllerRef.current?.abort()} aria-label="Stop generation" title="Stop generation">■</button>
              ) : (
                <button type="submit" className="send-button" disabled={!input.trim() && !image} aria-label="Send message" title="Send message">↑</button>
              )}
            </div>
          </form>
          <div className="composer-disclaimer">Ozzy can make mistakes. Check important information.</div>
        </footer>

        {workspaceOpen && (
          <aside className="workspace-panel" aria-label="File workspace">
            <header className="workspace-header">
              <div><span className="workspace-kicker">LOCAL WORKSPACE</span><h2>Files & editor</h2></div>
              <button className="workspace-close" onClick={() => setWorkspaceOpen(false)} aria-label="Close workspace">×</button>
            </header>
            <div className="workspace-toolbar">
              <input
                ref={workspaceFileRef}
                className="visually-hidden"
                type="file"
                multiple
                accept=".md,.markdown,.txt,.json,.js,.jsx,.ts,.tsx,.css,.html,.py,.sql,.yaml,.yml,.sh,.go,.rs,.java,.c,.cpp,.h,.toml"
                onChange={(event) => void loadWorkspaceFiles(event)}
              />
              <button className="workspace-action" onClick={() => workspaceFileRef.current?.click()}>＋ Import files</button>
              <button className="workspace-action" onClick={createWorkspaceFile}>New file</button>
              <button className="workspace-action workspace-download" onClick={downloadWorkspaceFile} disabled={!selectedFile}>Download</button>
            </div>
            <div className="workspace-file-list">
              {workspaceFiles.length === 0 ? (
                <div className="file-empty">No local files yet. Import a Markdown or code file to view and edit it.</div>
              ) : workspaceFiles.map((file) => (
                <div key={file.id} className={`workspace-file ${selectedFileId === file.id ? "workspace-file-active" : ""}`}>
                  <button className="workspace-file-select" onClick={() => { setSelectedFileId(file.id); setWorkspaceMode("preview"); }}>
                    <span className="file-type-icon">{/\.(md|markdown)$/i.test(file.name) ? "M↓" : "{ }"}</span>
                    <span>{file.name}</span>
                  </button>
                  <button className="workspace-file-remove" aria-label={`Remove ${file.name}`} onClick={() => {
                    const remaining = workspaceFiles.filter((item) => item.id !== file.id);
                    setWorkspaceFiles(remaining);
                    if (selectedFileId === file.id) setSelectedFileId(remaining[0]?.id ?? null);
                  }}>×</button>
                </div>
              ))}
            </div>
            {selectedFile ? (
              <>
                <div className="workspace-document-heading"><div><strong>{selectedFile.name}</strong><small>{selectedFile.content.length.toLocaleString()} characters · local to this session</small></div><span className="saved-indicator">● Local</span></div>
                <div className="workspace-mode-tabs">
                  <button className={workspaceMode === "preview" ? "mode-active" : ""} onClick={() => setWorkspaceMode("preview")}>{selectedIsMarkdown ? "Markdown preview" : "Code view"}</button>
                  <button className={workspaceMode === "edit" ? "mode-active" : ""} onClick={() => setWorkspaceMode("edit")}>Edit</button>
                </div>
                <div className={`workspace-content ${workspaceMode === "edit" ? "workspace-content-edit" : ""}`}>
                  {workspaceMode === "edit" ? (
                    <textarea className="file-editor" value={selectedFile.content} onChange={(event) => updateWorkspaceFile(event.target.value)} spellCheck={selectedIsMarkdown} aria-label={`Edit ${selectedFile.name}`} />
                  ) : selectedIsMarkdown ? (
                    <article className="markdown-viewer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{selectedFile.content}</ReactMarkdown></article>
                  ) : (
                    <pre className="code-viewer"><code>{selectedFile.content.split("\n").map((line, index) => <span className="code-line" key={index}>{line || " "}</span>)}</code></pre>
                  )}
                </div>
                <footer className="workspace-footer"><button onClick={addWorkspaceFileToChat}>Add file to chat <span>↗</span></button><small>File contents stay in this browser unless added to a message.</small></footer>
              </>
            ) : (
              <div className="workspace-empty-state"><div>⌘</div><strong>Your files, side by side</strong><p>Open a Markdown document to preview it, or edit code and download your changes.</p><button onClick={() => workspaceFileRef.current?.click()}>Choose a file</button></div>
            )}
          </aside>
        )}
      </section>
    </main>
  );
}
