/* global Zotero, ChromeUtils, Services, IOUtils, PathUtils, ZoteroAgentMdCache */
"use strict";

var ZoteroAgentAgy = (function () {
  let _subprocessMod = null;

  function getSubprocess() {
    if (!_subprocessMod) {
      let mod = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
      _subprocessMod = mod.Subprocess || mod;
    }
    return _subprocessMod;
  }

  function isWindows() {
    return !!(Zotero.isWin || (Services.appinfo && String(Services.appinfo.OS).toLowerCase().includes("win")));
  }

  function getEnv(name) {
    try {
      let env = Components.classes["@mozilla.org/process/environment;1"].getService(Components.interfaces.nsIEnvironment);
      return env.get(name) || "";
    } catch (_e) {
      return "";
    }
  }

  function stripAnsi(str) {
    return String(str || "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");
  }

  async function findBinary() {
    let candidates = [];
    if (isWindows()) {
      let localApp = getEnv("LOCALAPPDATA");
      let userProf = getEnv("USERPROFILE");
      if (localApp) candidates.push(PathUtils.join(localApp, "agy", "bin", "agy.exe"));
      if (userProf) {
        candidates.push(PathUtils.join(userProf, "AppData", "Local", "agy", "bin", "agy.exe"));
        candidates.push(PathUtils.join(userProf, ".local", "bin", "agy.exe"));
      }
    } else {
      let home = getEnv("HOME");
      if (home) {
        candidates.push(PathUtils.join(home, ".local", "bin", "agy"));
        candidates.push(PathUtils.join(home, ".agy", "bin", "agy"));
      }
      candidates.push("/usr/local/bin/agy", "/opt/homebrew/bin/agy");
    }

    for (let p of candidates) {
      try {
        if (await IOUtils.exists(p)) return p;
      } catch (_e) {}
    }

    try {
      let Subprocess = getSubprocess();
      if (typeof Subprocess.pathSearch === "function") {
        let found = await Subprocess.pathSearch(isWindows() ? "agy.exe" : "agy");
        if (found) return found;
      }
    } catch (_e) {}

    return "";
  }

  async function runSimple(command, args) {
    let Subprocess = getSubprocess();
    let proc = await Subprocess.call({
      command,
      arguments: args,
      stderr: "pipe"
    });
    let stdout = "";
    let stderr = "";
    let readOut = (async () => {
      let s;
      while ((s = await proc.stdout.readString())) stdout += s;
    })();
    let readErr = (async () => {
      let s;
      while ((s = await proc.stderr.readString())) stderr += s;
    })();
    await Promise.all([readOut, readErr]);
    let { exitCode } = await proc.wait();
    return { exitCode, stdout: stripAnsi(stdout), stderr: stripAnsi(stderr) };
  }

  async function getStatus() {
    let binaryPath = await findBinary();
    if (!binaryPath) {
      return { installed: false, binaryPath: "", loggedIn: false, detail: "" };
    }
    try {
      let res = await runSimple(binaryPath, ["login", "--status"]);
      let detail = (res.stdout || res.stderr || "").trim();
      return {
        installed: true,
        binaryPath,
        loggedIn: res.exitCode === 0,
        detail
      };
    } catch (e) {
      return {
        installed: true,
        binaryPath,
        loggedIn: false,
        detail: e && e.message ? e.message : String(e)
      };
    }
  }

  async function launchInstall() {
    let Subprocess = getSubprocess();
    if (isWindows()) {
      let comspec = getEnv("COMSPEC") || "C:\\Windows\\System32\\cmd.exe";
      let psCmd =
        "irm https://antigravity.google/cli/install.ps1 | iex; " +
        "if (Test-Path \"$env:LOCALAPPDATA\\agy\\bin\\agy.exe\") { & \"$env:LOCALAPPDATA\\agy\\bin\\agy.exe\" install }; " +
        "Write-Host ''; Write-Host 'Antigravity CLI (agy) install finished. Return to Zotero and click Login.' -ForegroundColor Green";
      await Subprocess.call({
        command: comspec,
        arguments: ["/c", "start", "Antigravity CLI Installer", "powershell.exe", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", psCmd]
      });
      return { launched: true };
    }

    // macOS / Linux: open terminal or run installer script directly
    let sh = "/bin/sh";
    let res = await runSimple(sh, ["-c", "curl -fsSL https://antigravity.google/cli/install.sh | sh"]);
    return { launched: true, exitCode: res.exitCode, detail: (res.stdout || res.stderr).trim() };
  }

  async function launchLogin() {
    let binaryPath = await findBinary();
    if (!binaryPath) {
      throw new Error("agy CLI is not installed yet.");
    }
    // Single explicit user-triggered login: agy login opens official browser OAuth directly
    let res = await runSimple(binaryPath, ["login"]);
    let detail = (res.stdout || res.stderr || "").trim();
    return {
      ok: res.exitCode === 0,
      detail
    };
  }

  async function listModels() {
    let binaryPath = await findBinary();
    if (!binaryPath) {
      throw new Error("agy CLI is not installed yet.");
    }
    let res = await runSimple(binaryPath, ["models"]);
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || "Failed to list agy models").trim().slice(0, 260));
    }

    let models = [];
    for (let rawLine of res.stdout.split(/\n/)) {
      let line = rawLine.trim();
      if (!line || line.startsWith("-") || line.startsWith("=") || /^model\b/i.test(line) || /^available\b/i.test(line)) {
        continue;
      }
      // Extract first token or model ID (handles table rows like "gemini-4-neon   Gemini 4 Neon ...")
      let cleaned = line.replace(/^[*•▸►✓✔\s]+/, "").trim();
      let firstCol = cleaned.split(/\s{2,}|\t/)[0].trim();
      let idMatch = firstCol.match(/^([a-zA-Z0-9][a-zA-Z0-9._:/-]{1,64})/);
      if (idMatch) {
        let candidate = idMatch[1];
        if (!["ID", "NAME", "MODEL", "MODELS", "ALIAS", "DEFAULT"].includes(candidate.toUpperCase())) {
          models.push(candidate);
        }
      }
    }
    return [...new Set(models)];
  }

  function buildPromptPayload(systemPrompt, messages, activeMdFile) {
    let blocks = [];
    if (systemPrompt) {
      blocks.push("=== SYSTEM INSTRUCTIONS & ZOTERO CONTEXT ===\n" + systemPrompt);
    }

    let cacheDir = typeof ZoteroAgentMdCache !== "undefined" ? ZoteroAgentMdCache.getCacheDir() : "";
    if (cacheDir) {
      let mdNote = activeMdFile
        ? `The full Markdown knowledge file for the active PDF (Outline + User Annotations Memory + Agent Memory + all pages) is in this workspace at: ${activeMdFile}`
        : `Cached PDF Markdown files (<attachmentKey>.md) and global MEMORY.md live in this workspace: ${cacheDir}`;
      blocks.push(
        `=== LOCAL ZOTERO MD WORKSPACE ===\n${mdNote}\n` +
          `If you need other pages, full-text search, or the table of contents of the PDF, read/search that .md file directly in the workspace instead of saying you can only see one page. If the user asks you to remember something, append it to MEMORY.md or the Agent Memory section of the paper's .md file.`
      );
    }

    if (Array.isArray(messages) && messages.length > 1) {
      let prior = messages
        .slice(0, -1)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}:\n${m.content}`)
        .join("\n\n---\n\n");
      blocks.push("=== CONVERSATION HISTORY ===\n" + prior);
    }

    let latest = Array.isArray(messages) && messages.length > 0 ? messages[messages.length - 1] : null;
    if (latest) {
      blocks.push("=== CURRENT USER REQUEST ===\n" + latest.content);
    }

    return blocks.join("\n\n");
  }

  function estimateTokens(str) {
    let s = String(str || "");
    if (!s) return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) > 0x2e80) cjk++;
    }
    return Math.ceil(cjk / 1.7 + (s.length - cjk) / 3.8);
  }

  async function streamChat({ profile, systemPrompt, messages, onDelta, onUsage, signal }) {
    let binaryPath = await findBinary();
    if (!binaryPath) {
      throw new Error("AGY_NOT_INSTALLED: Antigravity CLI (agy) is not installed. Click Settings -> Install agy CLI.");
    }

    // Ensure cache directory & active PDF .md exist so agy has the full PDF right in its workspace
    let cacheDir = "";
    let activeMdFile = "";
    try {
      if (typeof ZoteroAgentMdCache !== "undefined") {
        cacheDir = ZoteroAgentMdCache.getCacheDir() || "";
        if (cacheDir) {
          await IOUtils.makeDirectory(cacheDir, { ignoreExisting: true, createAncestors: true });
        }
        let win = Zotero.getMainWindow && Zotero.getMainWindow();
        let reader = typeof ZoteroAgentTools !== "undefined" ? ZoteroAgentTools.resolveTargetReader(win) : null;
        if (reader) {
          let entry = await ZoteroAgentMdCache.ensurePaperCacheForReader(reader);
          if (entry && entry.attachmentKey) {
            activeMdFile = entry.attachmentKey + ".md";
          }
        }
      }
    } catch (_e) {}

    let fullPayload = buildPromptPayload(systemPrompt, messages, activeMdFile);
    let latestUserText =
      Array.isArray(messages) && messages.length > 0 ? String(messages[messages.length - 1].content || "").trim() : "";

    let finalPromptArg = fullPayload;
    const MAX_INLINE_CHARS = 12000;
    if (fullPayload.length > MAX_INLINE_CHARS && cacheDir) {
      let ctxFile = PathUtils.join(cacheDir, "_current_context.md");
      await IOUtils.writeUTF8(ctxFile, fullPayload);
      finalPromptArg =
        `First read "_current_context.md" in the current workspace for the full Zotero system instructions, document context, and conversation history` +
        (activeMdFile ? ` (and "${activeMdFile}" if you need other pages of the PDF)` : "") +
        `, then directly answer the user's latest request:\n\n${latestUserText.slice(0, 4000)}`;
    }

    // All CLI flags MUST come before the positional prompt
    let args = ["--disable-slash-commands", "--output-format", "text"];
    let model = profile && profile.model ? String(profile.model).trim() : "";
    if (model && model.toLowerCase() !== "default") {
      args.push("--model", model);
    }
    args.push("-p", finalPromptArg);

    let Subprocess = getSubprocess();
    let callOpts = {
      command: binaryPath,
      arguments: args,
      stderr: "pipe"
    };
    if (cacheDir) callOpts.workdir = cacheDir;

    let proc = await Subprocess.call(callOpts);

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try {
        proc.kill();
      } catch (_e) {}
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        let err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      try {
        await proc.stdin.close();
      } catch (_e) {}

      let stderrText = "";
      let gotOutput = false;
      let fullOutput = "";

      let stderrTask = (async () => {
        try {
          let s;
          while ((s = await proc.stderr.readString())) stderrText += s;
        } catch (_e) {}
      })();

      let stdoutTask = (async () => {
        try {
          let chunk;
          while ((chunk = await proc.stdout.readString())) {
            if (aborted) break;
            let clean = stripAnsi(chunk);
            if (clean) {
              gotOutput = true;
              fullOutput += clean;
              if (onDelta) onDelta(clean);
            }
          }
        } catch (_e) {}
      })();

      await Promise.all([stdoutTask, stderrTask]);
      let { exitCode } = await proc.wait();

      if (aborted) {
        let err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }

      if (gotOutput && onUsage) {
        let inputTokens = estimateTokens(fullPayload);
        let outputTokens = estimateTokens(fullOutput);
        let totalTokens = inputTokens + outputTokens;
        onUsage({
          inputTokens,
          outputTokens,
          reasoningTokens: 0,
          cachedTokens: 0,
          totalTokens,
          lastContextTokens: totalTokens,
          estimated: true,
          hasUsage: true
        });
      }

      if (exitCode !== 0 && !gotOutput) {
        let errMsg = stripAnsi(stderrText).trim() || `agy exited with code ${exitCode}`;
        throw new Error(errMsg.slice(0, 500));
      }
    } finally {
      if (signal) {
        try {
          signal.removeEventListener("abort", onAbort);
        } catch (_e) {}
      }
    }
  }

  return {
    findBinary,
    getStatus,
    launchInstall,
    launchLogin,
    listModels,
    streamChat
  };
})();
