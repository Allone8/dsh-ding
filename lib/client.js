/**
 * dsh-ding — client half.
 *
 * Pops a toast in the frame's bottom-right corner whenever a session's task
 * finishes, or pauses awaiting the user's answer.
 *
 * Three disciplines, the same ones the shipped client plugins follow:
 *   1. Never break the shell. Every framework call is defensive: a missing
 *      slot, service, or API degrades this plugin to silence, never to an
 *      error surface. The overlay seat is additive — a fresh id beside the
 *      shipped entries, never a replacement.
 *   2. Never lie about state. Toasts fire on observed transitions of the
 *      Session UI status snapshot (running / pendingInteraction /
 *      completionUnread) — the same source the shell's own indicators read.
 *   3. Only theme tokens for colour (--dsw-*), on the theme's own surface:
 *      the card is --dsw-alias-bg-layer-2 with label-* text, never the
 *      always-dark system-toast fill, so it flips with the light/dark theme.
 *
 * Wiring: window.__ModuleLoader__.load registers this bundle's factory; the
 * shell materializes it as a client cordis plugin whose exports are the
 * object plugin — inject names the required client services, apply(ctx)
 * registers three slot entries: the toast stack into shell.overlay, one page
 * into settings.section, and its bell glyph into settings.section.icon. The
 * Session status source is resolved through ctx.inject() so a shell without
 * it still gets the settings page.
 */
window.__ModuleLoader__.load({
  id: "dsh-ding",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");

    /* ── constants ─────────────────────────────────────────────────────── */

    var PACKAGE_ID = "dsh-ding";
    var VERSION = "0.2.1";

    /** The frame-wide floating layer: "a badge, a toast stack or a status
     * pill all belong here" (ui-layout's slot declaration). */
    var OVERLAY_SLOT = "shell.overlay";
    var OVERLAY_ENTRY_ID = "ding-toasts";
    var OVERLAY_ENTRY_ORDER = 80;

    /** One page in the Settings panel, for the toggles. */
    var SETTINGS_SLOT = "settings.section";
    var SETTINGS_ENTRY_ID = "ding-settings";
    var SETTINGS_ENTRY_ORDER = 74;

    var STYLE_ID = PACKAGE_ID + "-styles";
    var STORAGE_KEY = "dsh-ding.settings.v1";

    /** Host route that restores and foregrounds the Desktop window. */
    var FOCUS_PATH = "/dsh-ding/focus";
    /** Host route that plays the reminder chime natively from the host. */
    var SOUND_PATH = "/dsh-ding/sound";
    /** Host route for the custom sound copy: upload, and GET ?file= bytes for WebAudio. */
    var SOUND_CUSTOM_PATH = "/dsh-ding/sound/custom";
    /** Host route for diagnostic logging controls and opening the log folder. */
    var DEBUG_PATH = "/dsh-ding/debug";
    /** Host route that shows a native Windows reminder toast. */
    var NOTIFY_PATH = "/dsh-ding/notify";
    /** Host route that takes a native toast back off the screen. */
    var DISMISS_PATH = "/dsh-ding/dismiss";
    /** Host route that holds the persistent settings document. */
    var SETTINGS_PATH = "/dsh-ding/settings";
    /** Full settings export envelope (GET) and import route (POST). */
    var SETTINGS_EXPORT_PATH = "/dsh-ding/settings/export";
    var SETTINGS_IMPORT_PATH = "/dsh-ding/settings/import";
    var SETTINGS_EXPORT_FORMAT = "dsh-ding-settings";
    var SETTINGS_EXPORT_FORMAT_VERSION = 1;
    var SETTINGS_IMPORT_MAX_BYTES = 4 * 1024 * 1024;
    /** How long a settings read/write may wait before falling back to localStorage. */
    var SETTINGS_WAIT_MS = 3000;
    /** One-shot marker recording that this browser's old settings were migrated. */
    var SETTINGS_MIGRATED_KEY = "dsh-ding-settings-migrated";
    /** Timeout for diagnostic control/open-folder requests. */
    var DEBUG_WAIT_MS = 3000;
    /** How long a click waits for the window to come forward before it
     *  navigates anyway: a stuck raise must never swallow the navigation.
     *  A tray-hidden window wakes through a second instance (~0.4–0.8s), so
     *  leave headroom for that launch plus the Win32 foreground step. */
    var FOCUS_WAIT_MS = 3000;
    /** How long to wait for the host sound route before falling back to WebAudio. */
    var SOUND_WAIT_MS = 800;
    /** Custom ringtone hard limits, the same on every platform. */
    var CUSTOM_SOUND_MAX_BYTES = 1024 * 1024;
    var CUSTOM_SOUND_MAX_SECONDS = 10;
    /** How long a native toast request may take before falling back to the page notification. */
    var NOTIFY_WAIT_MS = 5000;
    /** How long retracting a native toast may take; it is best effort. */
    var DISMISS_WAIT_MS = 3000;
    /** A native toast is considered to be waiting for its click for this long. */
    var NATIVE_PENDING_MS = 2 * 60 * 1000;

    /** Most recent toasts kept on screen at once. */
    var MAX_TOASTS = 5;
    /** An awaiting-answer toast lingers this long even unanswered; answering
     * the question dismisses it earlier. */
    var ASK_LINGER_MS = 10 * 60 * 1000;
    /** Choices offered for the finished-task toast duration; 0 = until closed. */
    var DURATION_CHOICES = [4000, 8000, 15000, 30000, 0];
    /** Diagnostic-log retention choices in days; 0 = keep forever. */
    var RETENTION_CHOICES = [3, 7, 14, 30, 0];
    /** Leave-animation window between marking a toast leaving and dropping it. */
    var LEAVE_MS = 220;

    /* ── copy ─────────────────────────────────────────────────────────── */

    var COPY = {
      zh: {
        pluginName: "任务提醒",
        doneBadge: "任务结束",
        doneMsg: "这轮任务跑完了，回来看结果",
        close: "关闭",
        nativeOpen: "打开会话",
        askBadge: "等你回答",
        askMsg: "任务停在这里，等你输入",
        approvalBadge: "等你审批",
        approvalMsg: "{toolName} 请求你的批准",
        longtaskBadge: "长任务运行中",
        longtaskMsg: "这轮任务已运行 {duration}，还在继续",
        eventNameDone: "任务结束",
        eventNameApproval: "审批提醒",
        eventNamePlanReview: "计划评审",
        eventNameQuestion: "提问",
        eventNameLongtask: "长任务运行中",
        goTitle: "点击打开该会话",
        settingsNav: "任务提醒",
        settingsSearch: "搜索设置…",
        categoryOverview: "总览",
        categoryEvents: "事件开关",
        categoryGeneral: "通道与通用",
        categorySound: "铃声与音量",
        categoryTemplates: "通知模板",
        categoryImportExport: "导入 / 导出",
        categoryDiagnostics: "诊断日志",
        settingsStorageHost: "宿主 JSON",
        settingsStorageRevision: "修订",
        settingsStorageSaved: "已保存 ✓",
        settingsStorageLocal: "当前为本机浏览器存储，宿主不可用。恢复后以宿主为准。",
        settingsOverviewEvents: "事件开关已开",
        settingsOverviewVolume: "音量",
        settingsOverviewSound: "自定义铃声",
        settingsOverviewTemplates: "模板为默认文案",
        settingsOverviewByCategory: "按分类进入",
        settingsSoundNone: "未选择",
        settingsSoundDefault: "默认",
        settingsSoundIntro: "新增。一套全局自定义铃声，所有提醒都播它。",
        soundVolumeLabel: "音量",
        soundVolumeHint: "0–100，默认 100；只作用于提示音，0 = 静音",
        soundPreview: "试听",
        customSoundLabel: "自定义铃声",
        customSoundHint: ".wav · 16-bit PCM · 44.1/48 kHz · 单/双声道 · ≤ 1 MB · ≤ 10 秒",
        customSoundChoose: "选择 WAV 文件…",
        customSoundRestore: "恢复默认",
        settingsSoundPlatform: "Windows / macOS 桌面端完整；Linux 与远程浏览器仅页面内 WebAudio。试听走真提醒同一条播放链路（只放声，不弹通知）。",
        settingsIoTitle: "导入 / 导出设置",
        settingsIoIntro: "把当前设置导出为单个 JSON 文件，或从导出的文件整份覆盖当前设置。",
        settingsIoExport: "导出设置",
        settingsIoImport: "导入设置…",
        settingsIoConfirm: "将用这份文件覆盖当前全部设置（{total} 项中 {diff} 项不同），确定？",
        settingsIoConfirmButton: "确认导入",
        settingsIoCancelled: "取消",
        settingsIoSuccess: "已导入设置",
        settingsIoExported: "已导出设置",
        settingsIoErrorJson: "不是有效的 JSON 文件",
        settingsIoErrorFormat: "不是 dsh-ding 的设置文件",
        settingsIoErrorVersion: "文件来自更新版本的 dsh-ding，请升级后再导入",
        settingsIoErrorField: "第 1 项不合法：{path}（{detail}）",
        settingsIoErrorStale: "设置已在别处被改过，已刷新，请再导入一次",
        settingsIoErrorRead: "无法读取文件",
        settingsIoErrorTooLarge: "文件过大（超过 4 MiB）",
        settingsIoErrorHost: "宿主不可用，无法导入",
        soundErrorType: "只支持 .wav 文件（16-bit PCM、44.1/48 kHz、单/双声道）",
        soundErrorSize: "文件超过 1 MB 上限",
        soundErrorDuration: "时长超过 10 秒上限",
        soundErrorRead: "无法读取该文件",
        soundErrorUpload: "保存失败，请检查宿主是否可用",
        settingsComingSoon: "此分类的控件将在后续实施切片中加入。",
        settingsEventsIntro:
          "事件级总闸，默认全开。关掉 = 该事件不弹窗、不响铃、不发系统通知。通道总闸在「通道与通用」。任务结束没有独立开关。",
        settingsTemplatesIntro: "按事件类型各一份：标题 + 正文。留空 = 用该事件的默认文案。",
        templateTitleLabel: "标题模板",
        templateBodyLabel: "正文模板",
        templatePlaceholder: "留空 = 用默认文案",
        templateVariables: "可用变量：{sessionTitle} {event} {time} {projectName} {toolName} {duration} {sessionId}（toolName 仅审批，duration 仅长任务）。未知变量保存时标红「未知变量 {name}」。",
        templateReset: "恢复默认文案",
        eventApprovalLabel: "审批提醒",
        eventApprovalHint: "工具等你批准时",
        eventPlanReviewLabel: "计划评审",
        eventPlanReviewHint: "计划等你评审时",
        eventQuestionLabel: "提问",
        eventQuestionHint: "问题等你回答时",
        eventLongtaskHint: "任务持续运行达到阈值时",
        longtaskThresholdLabel: "阈值",
        longtaskThresholdUnit: "分钟",
        longtaskThresholdRange: "（1–120）",
        longtaskThresholdAria: "长任务运行中阈值（分钟）",
        settingsIntro:
          "会话任务结束或等待回答时，在界面右下角弹窗提醒；支持跨平台系统通知与提示音（Windows/macOS 桌面端支持后台原生发声，其余环境自动回退浏览器音频；点击通知跳回会话，Windows 额外支持自动提窗）。",
        toastToggle: "右下角弹窗",
        toastHint: "任务结束 / 等待回答时，在界面右下角弹出提醒",
        nativeToggle: "系统通知",
        nativeHint: "窗口未聚焦时用系统通知提醒（支持桌面端与浏览器，需已开启通知权限）",
        soundToggle: "提示音",
        soundHint: "提醒出现时播放一声轻提示音（Windows/macOS 桌面端后台原生发声，Linux 与网页端自动回退浏览器音频）",
        durationLabel: "弹窗停留时间",
        durationHint: "提醒自动消失前的停留时长，应用内弹窗与系统通知（含“等你回答”）都按这个时长收起",
        dur4: "4 秒",
        dur8: "8 秒（默认）",
        dur15: "15 秒",
        dur30: "30 秒",
        dur0: "直到手动关闭",
        permTitle: "系统通知权限",
        permHint: "窗口未聚焦时推送系统通知所需的权限状态",
        permStatusGranted: "已开启",
        permStatusDenied: "已被拒绝",
        permStatusDefault: "未开启",
        permStatusUnsupported: "不支持",
        nativeGranted: "系统通知权限：已开启",
        nativeDenied: "系统通知权限：已被拒绝",
        nativeDefault: "系统通知权限：未开启",
        nativeUnsupported: "当前环境不支持系统通知",
        nativeEnable: "开启系统通知",
        previewTitle: "效果预览",
        previewHint: "发送一条测试提醒，确认当前环境下的弹窗、系统通知与提示音正常",
        preview: "试一下弹窗",
        nativePreview: "试一下系统通知",
        debugToggle: "诊断日志",
        debugHint: "开启后记录通知点击、提窗与窗口状态日志，用于排查异常",
        retentionLabel: "日志保留",
        retentionHint: "超过所选天数的诊断日志会在写入时自动清理",
        retention3: "3 天",
        retention7: "7 天（默认）",
        retention14: "14 天",
        retention30: "30 天",
        retentionForever: "永久保留",
        debugOpenDir: "打开日志文件夹",
        debugOpenFailed: "当前环境不支持打开本地日志文件夹"
      },
      en: {
        pluginName: "Ding",
        doneBadge: "Task finished",
        doneMsg: "This run has ended — come see the results",
        close: "Dismiss",
        nativeOpen: "Open session",
        askBadge: "Awaiting your answer",
        askMsg: "The task is paused, waiting for your input",
        approvalBadge: "Awaiting your approval",
        approvalMsg: "{toolName} is requesting your approval",
        longtaskBadge: "Long task running",
        longtaskMsg: "This run has been going for {duration} and is still running",
        eventNameDone: "Task finished",
        eventNameApproval: "Approval reminder",
        eventNamePlanReview: "Plan review",
        eventNameQuestion: "Question",
        eventNameLongtask: "Long task running",
        goTitle: "Click to open this session",
        settingsNav: "Ding",
        settingsSearch: "Search settings…",
        categoryOverview: "Overview",
        categoryEvents: "Event switches",
        categoryGeneral: "Channels & general",
        categorySound: "Sound & volume",
        categoryTemplates: "Notification templates",
        categoryImportExport: "Import / export",
        categoryDiagnostics: "Diagnostic logs",
        settingsStorageHost: "Host JSON",
        settingsStorageRevision: "rev",
        settingsStorageSaved: "Saved ✓",
        settingsStorageLocal: "Using this browser's local storage because the host is unavailable. The host wins once it recovers.",
        settingsOverviewEvents: "Event switches on",
        settingsOverviewVolume: "Volume",
        settingsOverviewSound: "Custom sound",
        settingsOverviewTemplates: "Templates at default",
        settingsOverviewByCategory: "Browse by category",
        settingsSoundNone: "None selected",
        settingsSoundDefault: "Default",
        settingsSoundIntro: "New. One global custom sound for every reminder.",
        soundVolumeLabel: "Volume",
        soundVolumeHint: "0–100, default 100; only affects the chime — 0 = silent",
        soundPreview: "Preview",
        customSoundLabel: "Custom sound",
        customSoundHint: ".wav · 16-bit PCM · 44.1/48 kHz · mono/stereo · ≤ 1 MB · ≤ 10 s",
        customSoundChoose: "Choose WAV file…",
        customSoundRestore: "Restore default",
        settingsSoundPlatform: "Full on Windows / macOS desktop; Linux and remote browsers use in-page WebAudio only. Preview uses the same playback path as a real reminder (sound only, no toast).",
        settingsIoTitle: "Import / export settings",
        settingsIoIntro: "Export the current settings as a single JSON file, or import one to replace all current settings.",
        settingsIoExport: "Export settings",
        settingsIoImport: "Import settings…",
        settingsIoConfirm: "This will replace all current settings with this file ({total} items, {diff} different), continue?",
        settingsIoConfirmButton: "Confirm import",
        settingsIoCancelled: "Cancel",
        settingsIoSuccess: "Settings imported",
        settingsIoExported: "Settings exported",
        settingsIoErrorJson: "Not a valid JSON file",
        settingsIoErrorFormat: "Not a dsh-ding settings file",
        settingsIoErrorVersion: "This file is from a newer dsh-ding version — please upgrade first",
        settingsIoErrorField: "Item 1 is invalid: {path} ({detail})",
        settingsIoErrorStale: "Settings were changed elsewhere and have been refreshed — import the file again",
        settingsIoErrorRead: "Could not read the file",
        settingsIoErrorTooLarge: "The file is too large (over 4 MiB)",
        settingsIoErrorHost: "The host is unavailable — cannot import",
        soundErrorType: "Only .wav files are accepted (16-bit PCM, 44.1/48 kHz, mono or stereo)",
        soundErrorSize: "The file is larger than 1 MB",
        soundErrorDuration: "The clip is longer than 10 seconds",
        soundErrorRead: "Could not read that file",
        soundErrorUpload: "Could not save the sound — is the host available?",
        settingsComingSoon: "Controls for this category arrive in later implementation slices.",
        settingsEventsIntro:
          "Event-level master switches, all on by default. Off means no toast, no chime, no system notification for that event. Channel master switches live in Channels & general. Task finish has no separate switch.",
        settingsTemplatesIntro: "One title + body template per event type. Leave a field blank to use that event's default copy.",
        templateTitleLabel: "Title template",
        templateBodyLabel: "Body template",
        templatePlaceholder: "Leave blank to use the default copy",
        templateVariables: "Available variables: {sessionTitle} {event} {time} {projectName} {toolName} {duration} {sessionId} (toolName for approval only, duration for longtask only). Unknown variables are marked in red on save: 「未知变量 {name}」.",
        templateReset: "Restore default copy",
        eventApprovalLabel: "Approval reminder",
        eventApprovalHint: "When a tool is waiting for your approval",
        eventPlanReviewLabel: "Plan review",
        eventPlanReviewHint: "When a plan is waiting for your review",
        eventQuestionLabel: "Question",
        eventQuestionHint: "When a question is waiting for your answer",
        eventLongtaskHint: "When a run has been going for the threshold",
        longtaskThresholdLabel: "Threshold",
        longtaskThresholdUnit: "minutes",
        longtaskThresholdRange: "(1–120)",
        longtaskThresholdAria: "Long task threshold (minutes)",
        settingsIntro:
          "Pops a bottom-right toast when a session finishes or awaits your answer; supports cross-platform OS notifications and chimes (native background audio on Windows/macOS desktop with WebAudio fallback elsewhere; clicking opens the session and raises the window on Windows).",
        toastToggle: "Bottom-right toast",
        toastHint: "Show the in-app toast on finish / awaiting answer",
        nativeToggle: "System notifications",
        nativeHint: "Notify via the OS when unfocused (desktop and browser; requires notification permission)",
        soundToggle: "Chime",
        soundHint: "Play a soft chime on reminders (native background audio on Windows/macOS desktop; browser WebAudio fallback elsewhere)",
        durationLabel: "Toast duration",
        durationHint: "How long a reminder stays on screen — applies to the in-app toast and the system notification, awaiting-answer reminders included",
        dur4: "4s",
        dur8: "8s (default)",
        dur15: "15s",
        dur30: "30s",
        dur0: "Until dismissed",
        permTitle: "Notification permission",
        permHint: "Permission state required for OS notifications when unfocused",
        permStatusGranted: "Enabled",
        permStatusDenied: "Denied",
        permStatusDefault: "Not enabled",
        permStatusUnsupported: "Unsupported",
        nativeGranted: "System notifications: enabled",
        nativeDenied: "System notifications: denied",
        nativeDefault: "System notifications: not enabled",
        nativeUnsupported: "System notifications are not supported here",
        nativeEnable: "Enable system notifications",
        previewTitle: "Preview",
        previewHint: "Send a sample reminder to verify toasts, OS notifications, and chime here",
        preview: "Preview a toast",
        nativePreview: "Test system notification",
        debugToggle: "Diagnostic logs",
        debugHint: "Record notification click, window focus, and visibility logs to a local file",
        retentionLabel: "Log retention",
        retentionHint: "Diagnostic logs older than the selected window are cleaned up on write",
        retention3: "3 days",
        retention7: "7 days (default)",
        retention14: "14 days",
        retention30: "30 days",
        retentionForever: "Keep forever",
        debugOpenDir: "Open log folder",
        debugOpenFailed: "Cannot open the local log folder in this environment"
      }
    };

    /** The optional client locale service, resolved in apply(). */
    var hostLocale = null;

    function readLocaleService(ctx) {
      try {
        if (ctx && typeof ctx.get === "function") {
          var service = ctx.get("locale");
          if (service) return service;
        }
      } catch (error) {
        /* absent in tests and in shells that do not ship the service */
      }
      return null;
    }

    function currentLocaleId() {
      var lang = "";
      try {
        if (hostLocale !== null) {
          if (typeof hostLocale.getLocale === "function") {
            var current = hostLocale.getLocale();
            // The shipped locale service returns its snapshot object
            // ({ active, locales, revision }) from getLocale(); older
            // implementations returned the id string itself. Accept both so
            // the toast copy follows the GUI language instead of falling
            // back to English on every page.
            lang = String(
              current && typeof current === "object" ? current.active || current.locale || "" : current || ""
            );
          } else if (typeof hostLocale.getSnapshot === "function") {
            var snapshot = hostLocale.getSnapshot() || {};
            lang = String(snapshot.active || snapshot.locale || "");
          }
        }
      } catch (error) {
        /* fall through to the browser language */
      }
      if (!lang) {
        try {
          lang = String(navigator.language || "");
        } catch (error) {
          lang = "";
        }
      }
      return lang;
    }

    function copy() {
      return currentLocaleId().toLowerCase().indexOf("zh") === 0 ? COPY.zh : COPY.en;
    }

    function inlineText(value) {
      if (value === null || value === undefined) return "";
      return String(value).replace(/\s+/g, " ").trim();
    }

    function truncateCodePoints(value, limit) {
      var text = String(value === null || value === undefined ? "" : value);
      var points = Array.from(text);
      if (points.length <= limit) return text;
      return points.slice(0, Math.max(0, limit - 1)).join("") + "…";
    }

    function localizedDisplayReason(displayReason) {
      if (!displayReason || typeof displayReason !== "object") return "";
      var locale = "";
      try {
        locale = String(currentLocaleId() || "");
      } catch (error) {
        locale = "";
      }
      var candidates = [];
      if (locale) {
        candidates.push(locale);
        var base = locale.split(/[-_]/)[0];
        if (base && base !== locale) candidates.push(base);
      }
      candidates.push("en");
      for (var i = 0; i < candidates.length; i++) {
        var candidate = displayReason[candidates[i]];
        if (typeof candidate === "string" && inlineText(candidate)) return inlineText(candidate);
      }
      return "";
    }

    function approvalDetailText(detail) {
      if (!detail) return "";
      var display = localizedDisplayReason(detail.displayReason);
      if (display) return display;
      return inlineText(detail.reason);
    }

    /** The approval toast body: the {toolName} template plus one detail
     *  (localized displayReason, else reason, else nothing), single-lined and
     *  capped to 200 code points. */
    function approvalMessage(detail, c) {
      var value = detail || {};
      var text = String(c.approvalMsg).split("{toolName}").join(inlineText(value.toolName));
      var extra = approvalDetailText(value);
      if (extra) text += (c === COPY.zh ? "：" : ": ") + extra;
      return truncateCodePoints(inlineText(text), 200);
    }

    /** The elapsed time shown in a long-task reminder, from this timer only. */
    function formatLongtaskDuration(ms, c) {
      var minutes = Math.max(1, Math.round((Number(ms) || 0) / 60000));
      if (c === COPY.zh) return minutes + " 分钟";
      return minutes === 1 ? "1 minute" : minutes + " minutes";
    }

    function longtaskMessage(detail, c) {
      var ms = detail && typeof detail.durationMs === "number" ? detail.durationMs : 0;
      return String(c.longtaskMsg).split("{duration}").join(formatLongtaskDuration(ms, c));
    }

    function eventDisplayName(event, c) {
      var names = c || copy();
      if (event === "done") return names.eventNameDone;
      if (event === "approval") return names.eventNameApproval;
      if (event === "plan-review") return names.eventNamePlanReview;
      if (event === "question") return names.eventNameQuestion;
      if (event === "longtask") return names.eventNameLongtask;
      return "";
    }

    var TEMPLATE_EVENT_KEYS = ["done", "approval", "plan-review", "question", "longtask"];
    var TEMPLATE_VARIABLE_NAMES = [
      "sessionTitle",
      "event",
      "time",
      "projectName",
      "toolName",
      "duration",
      "sessionId"
    ];
    var TEMPLATE_TITLE_LIMIT = 80;
    var TEMPLATE_BODY_LIMIT = 200;
    var TEMPLATE_VARIABLE_RE = /\{(sessionTitle|event|time|projectName|toolName|duration|sessionId)\}/g;

    function blankTemplateSettings() {
      return {
        done: { title: "", body: "" },
        approval: { title: "", body: "" },
        "plan-review": { title: "", body: "" },
        question: { title: "", body: "" },
        longtask: { title: "", body: "" }
      };
    }

    function cloneTemplateSettings(value) {
      var out = blankTemplateSettings();
      if (!value || typeof value !== "object" || Array.isArray(value)) return out;
      for (var i = 0; i < TEMPLATE_EVENT_KEYS.length; i++) {
        var event = TEMPLATE_EVENT_KEYS[i];
        var slot = value[event];
        if (slot && typeof slot === "object" && !Array.isArray(slot)) {
          if (typeof slot.title === "string") out[event].title = slot.title;
          if (typeof slot.body === "string") out[event].body = slot.body;
        }
      }
      return out;
    }

    /** Every {name}-shaped token that is not in the seven-name whitelist. */
    function templateUnknownVariables(text) {
      var names = [];
      var source = String(text === null || text === undefined ? "" : text);
      var re = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
      var match;
      while ((match = re.exec(source)) !== null) {
        var name = match[1];
        if (TEMPLATE_VARIABLE_NAMES.indexOf(name) < 0 && names.indexOf(name) < 0) names.push(name);
      }
      return names;
    }

    /** Message list for one template field; non-empty means the edit cannot be saved. */
    function templateFieldIssues(text, limit) {
      var issues = [];
      var names = templateUnknownVariables(text);
      for (var i = 0; i < names.length; i++) issues.push("未知变量 {" + names[i] + "}");
      if (Array.from(String(text === null || text === undefined ? "" : text)).length > limit) {
        issues.push("最多 " + limit + " 个码点");
      }
      return issues;
    }

    /** Closed-shape validation for a whole templates object (client-side save gate). */
    function normalizeTemplateSettings(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      for (var key in value) {
        if (TEMPLATE_EVENT_KEYS.indexOf(key) < 0) return null;
      }
      var out = blankTemplateSettings();
      for (var i = 0; i < TEMPLATE_EVENT_KEYS.length; i++) {
        var event = TEMPLATE_EVENT_KEYS[i];
        var slot = value[event];
        if (slot === undefined) continue;
        if (!slot || typeof slot !== "object" || Array.isArray(slot)) return null;
        for (var field in slot) {
          if (field !== "title" && field !== "body") return null;
        }
        var title = slot.title === undefined ? "" : slot.title;
        var body = slot.body === undefined ? "" : slot.body;
        if (typeof title !== "string" || typeof body !== "string") return null;
        if (templateUnknownVariables(title).length > 0 || templateUnknownVariables(body).length > 0) return null;
        if (Array.from(title).length > TEMPLATE_TITLE_LIMIT || Array.from(body).length > TEMPLATE_BODY_LIMIT) return null;
        out[event] = { title: title, body: body };
      }
      return out;
    }

    function basenameOfPath(value) {
      var text = String(value === null || value === undefined ? "" : value).replace(/[\\/]+$/, "");
      if (!text) return "";
      var parts = text.split(/[\\/]/);
      return parts[parts.length - 1] || "";
    }

    /** workspaces display name, falling back to the session's cwd basename. */
    function projectNameOf(sessionId) {
      try {
        var workspaces = optionalService("workspaces");
        var list = workspaces && workspaces.list;
        var snapshot = list && typeof list.getSnapshot === "function" ? list.getSnapshot() : null;
        if (!snapshot && workspaces && typeof workspaces.getSnapshot === "function") snapshot = workspaces.getSnapshot();
        var items = snapshot && Array.isArray(snapshot.items) ? snapshot.items : Array.isArray(snapshot) ? snapshot : [];
        for (var i = 0; i < items.length; i++) {
          var workspace = items[i];
          if (!workspace || !Array.isArray(workspace.sessionIds)) continue;
          if (workspace.sessionIds.indexOf(sessionId) >= 0 && typeof workspace.title === "string" && workspace.title) return workspace.title;
        }
      } catch (error) {
        /* fall back to the cwd label */
      }
      try {
        var rows = sessionRows();
        var row = rows && rows.byId ? rows.byId[sessionId] : null;
        if (row && typeof row.cwd === "string" && row.cwd) return basenameOfPath(row.cwd);
      } catch (error) {
        /* no project name available */
      }
      return "";
    }

    function templateVariableValues(event, sessionId, detail, c) {
      var names = c || copy();
      var value = detail || {};
      var durationMs = typeof value.durationMs === "number" ? value.durationMs : 0;
      return {
        sessionTitle: titleOf(sessionId),
        event: eventDisplayName(event, names),
        time: formatTime(Date.now()),
        projectName: projectNameOf(sessionId),
        toolName: event === "approval" && value.toolName !== undefined && value.toolName !== null ? String(value.toolName) : "",
        duration: event === "longtask" ? formatLongtaskDuration(durationMs, names) : "",
        sessionId: String(sessionId)
      };
    }

    function defaultEventBody(event, c, detail) {
      if (event === "approval") return approvalMessage(detail, c);
      if (event === "longtask") return longtaskMessage(detail, c);
      if (event === "plan-review" || event === "question") return c.askMsg;
      return c.doneMsg;
    }

    /** One template field: blank/whitespace or a blank render falls back; then the code-point cap. */
    function applyTemplateText(templateText, variables, fallback, limit) {
      var text = typeof templateText === "string" ? templateText : "";
      if (text.trim() === "") return truncateCodePoints(fallback, limit);
      var rendered = text.replace(TEMPLATE_VARIABLE_RE, function (match, name) {
        var value = variables && Object.prototype.hasOwnProperty.call(variables, name) ? variables[name] : "";
        return value === null || value === undefined ? "" : String(value);
      });
      if (rendered.trim() === "") return truncateCodePoints(fallback, limit);
      return truncateCodePoints(rendered, limit);
    }

    /** The one pair handed to pushToast / hostNotify / pageNotify. */
    function renderNotification(event, sessionId, detail, c) {
      var names = c || copy();
      var variables = templateVariableValues(event, sessionId, detail, names);
      var templates = settingsState.templates && typeof settingsState.templates === "object" ? settingsState.templates : {};
      var slot = templates[event] && typeof templates[event] === "object" ? templates[event] : {};
      return {
        title: applyTemplateText(slot.title, variables, titleOf(sessionId), TEMPLATE_TITLE_LIMIT),
        body: applyTemplateText(slot.body, variables, defaultEventBody(event, names, detail), TEMPLATE_BODY_LIMIT)
      };
    }


    /* ── settings ─────────────────────────────────────────────────────── */

    var DEFAULT_SETTINGS = {
      toast: true,
      native: true,
      sound: true,
      durationMs: 8000,
      debug: false,
      retentionDays: 7,
      approval: true,
      "plan-review": true,
      question: true,
      longtask: true,
      longtaskThresholdMs: 600000,
      templates: blankTemplateSettings(),
      soundVolume: 100,
      customSound: null
    };

    /** The seven categories of the variant-B settings shell, in fixed order. */
    var SETTINGS_CATEGORIES = [
      { id: "overview", label: "categoryOverview" },
      { id: "events", label: "categoryEvents" },
      { id: "general", label: "categoryGeneral" },
      { id: "sound", label: "categorySound" },
      { id: "templates", label: "categoryTemplates" },
      { id: "io", label: "categoryImportExport" },
      { id: "diagnostics", label: "categoryDiagnostics" }
    ];

    var settingsState = loadSettings();
    var settingsListeners = new Set();
    var settingsStatusListeners = new Set();
    var settingsRevision = 0;
    var settingsHostAvailable = null;
    var settingsStatusState = { hostAvailable: null };

    function defaultSettingsCopy() {
      var out = {};
      for (var key in DEFAULT_SETTINGS) out[key] = DEFAULT_SETTINGS[key];
      out.templates = cloneTemplateSettings(DEFAULT_SETTINGS.templates);
      return out;
    }

    function isValidLongtaskThreshold(value) {
      return typeof value === "number" && Number.isInteger(value) && value >= 60000 && value <= 7200000;
    }

    function isValidSoundVolume(value) {
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
    }

    function isSafeSoundFileName(value) {
      return typeof value === "string" && /^[A-Za-z0-9._-]+$/.test(value) && value.indexOf("..") < 0 && /\.wav$/i.test(value);
    }

    function isValidCustomSound(value) {
      if (value === null) return true;
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      for (var key in value) {
        if (key !== "name" && key !== "file") return false;
      }
      return typeof value.name === "string" && value.name.trim() !== "" && isSafeSoundFileName(value.file);
    }

    function normalizeCustomSoundValue(value) {
      if (!isValidCustomSound(value) || value === null) return null;
      return { name: value.name, file: value.file };
    }

    /** Read the browser's legacy localStorage value, or null when there is none / it is corrupt. */
    function readStoredSettings() {
      try {
        var raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        var saved = JSON.parse(raw);
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
        var out = defaultSettingsCopy();
        for (var name in DEFAULT_SETTINGS) {
          if (typeof saved[name] === typeof DEFAULT_SETTINGS[name]) out[name] = saved[name];
        }
        if (!isValidLongtaskThreshold(out.longtaskThresholdMs)) out.longtaskThresholdMs = DEFAULT_SETTINGS.longtaskThresholdMs;
        if (!isValidSoundVolume(out.soundVolume)) out.soundVolume = DEFAULT_SETTINGS.soundVolume;
        out.customSound = normalizeCustomSoundValue(out.customSound);
        out.templates = cloneTemplateSettings(saved.templates);
        return out;
      } catch (error) {
        /* unreadable or corrupt settings count as no old value */
        return null;
      }
    }

    function loadSettings() {
      return readStoredSettings() || defaultSettingsCopy();
    }

    function saveSettings() {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settingsState));
      } catch (error) {
        /* storage may be unavailable (private mode); the session copy still works */
      }
    }

    function emit(listeners) {
      var snapshot = [];
      listeners.forEach(function (listener) {
        snapshot.push(listener);
      });
      for (var i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i]();
        } catch (error) {
          /* a listener's failure never blocks the others */
        }
      }
    }

    var settingsObservable = {
      getSnapshot: function () {
        return settingsState;
      },
      subscribe: function (listener) {
        settingsListeners.add(listener);
        return function () {
          settingsListeners.delete(listener);
        };
      }
    };

    var settingsStatusObservable = {
      getSnapshot: function () {
        return settingsStatusState;
      },
      subscribe: function (listener) {
        settingsStatusListeners.add(listener);
        return function () {
          settingsStatusListeners.delete(listener);
        };
      }
    };

    function setSettingsHostAvailable(available) {
      if (settingsHostAvailable === available) return;
      settingsHostAvailable = available;
      settingsStatusState = { hostAvailable: available };
      emit(settingsStatusListeners);
    }

    function canUseSettingsHost() {
      try {
        return typeof fetch === "function" && typeof window !== "undefined" && !!window.location;
      } catch (error) {
        return false;
      }
    }

    function hasSettingsMigrationMarker() {
      try {
        return window.localStorage.getItem(SETTINGS_MIGRATED_KEY) !== null;
      } catch (error) {
        return false;
      }
    }

    function markSettingsMigrated() {
      try {
        window.localStorage.setItem(SETTINGS_MIGRATED_KEY, "1");
      } catch (error) {
        /* the migration already landed on the host */
      }
    }

    /** Keep the six known keys from a host payload; malformed/missing keys fall back to defaults. */
    function normalizeRemoteSettings(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      var out = defaultSettingsCopy();
      for (var name in DEFAULT_SETTINGS) {
        if (typeof raw[name] === typeof DEFAULT_SETTINGS[name]) out[name] = raw[name];
      }
      if (!isValidLongtaskThreshold(out.longtaskThresholdMs)) out.longtaskThresholdMs = DEFAULT_SETTINGS.longtaskThresholdMs;
      if (!isValidSoundVolume(out.soundVolume)) out.soundVolume = DEFAULT_SETTINGS.soundVolume;
      out.customSound = normalizeCustomSoundValue(out.customSound);
      out.templates = cloneTemplateSettings(raw.templates);
      return out;
    }

    function adoptHostPayload(payload) {
      if (!payload || typeof payload !== "object") return false;
      var next = normalizeRemoteSettings(payload.settings);
      if (!next) return false;
      if (typeof payload.revision !== "number" || !isFinite(payload.revision) || payload.revision < 0) return false;
      settingsState = next;
      settingsRevision = payload.revision;
      saveSettings();
      setSettingsHostAvailable(true);
      emit(settingsListeners);
      checkLongtasks(Date.now());
      return true;
    }

    /** One-time silent migration of this browser's legacy localStorage settings. */
    function migrateLocalSettings(localSettings) {
      return settingsRequest("POST", { settings: localSettings, baseRevision: 0 }, SETTINGS_WAIT_MS).then(function (result) {
        if (result && result.status === 200 && result.body && result.body.ok === true) {
          var adopted = adoptHostPayload(result.body);
          if (adopted) markSettingsMigrated();
          return adopted;
        }
        if (result && result.status === 409 && result.body && result.body.settings) {
          /* Someone wrote first: the host wins and the old browser value is left alone. */
          return adoptHostPayload(result.body);
        }
        setSettingsHostAvailable(false);
        return false;
      }).catch(function () {
        setSettingsHostAvailable(false);
        return false;
      });
    }

    /** Read the host document on startup / focus; fall back to the localStorage mirror. */
    function loadSettingsFromHost() {
      if (!canUseSettingsHost()) return Promise.resolve(false);
      return settingsRequest("GET", undefined, SETTINGS_WAIT_MS).then(function (result) {
        if (!result || result.status !== 200 || !result.body || result.body.ok !== true) {
          setSettingsHostAvailable(false);
          return false;
        }
        var revision = result.body.revision;
        if (revision === 0 && !hasSettingsMigrationMarker()) {
          var old = readStoredSettings();
          if (old) return migrateLocalSettings(old);
        }
        if (!adoptHostPayload(result.body)) {
          setSettingsHostAvailable(false);
          return false;
        }
        return true;
      }).catch(function () {
        setSettingsHostAvailable(false);
        return false;
      });
    }

    /** Push one whole settings document with the current baseRevision. */
    function pushSettingsToHost(next) {
      if (!canUseSettingsHost()) return Promise.resolve(false);
      return settingsRequest("POST", { settings: next, baseRevision: settingsRevision }, SETTINGS_WAIT_MS).then(function (result) {
        if (!result) {
          setSettingsHostAvailable(false);
          return false;
        }
        if (result.status === 200 && result.body && result.body.ok === true && result.body.settings) {
          return adoptHostPayload(result.body);
        }
        if (result.status === 409 && result.body && result.body.settings) {
          /* Lost the optimistic race: take the fresher host document and its revision. */
          return adoptHostPayload(result.body);
        }
        if (result.status !== 200 && result.status !== 409) setSettingsHostAvailable(false);
        return false;
      }).catch(function () {
        setSettingsHostAvailable(false);
        return false;
      });
    }

    function armSettingsSync() {
      if (!canUseSettingsHost()) return function () {};
      var refresh = function () {
        if (!disposed) loadSettingsFromHost();
      };
      try {
        window.addEventListener("focus", refresh);
      } catch (error) {
        /* a shell without window events still loads once below */
      }
      try {
        document.addEventListener("visibilitychange", refresh);
      } catch (error) {
        /* a shell without document events still loads once below */
      }
      return function () {
        try {
          window.removeEventListener("focus", refresh);
        } catch (error) {
          /* nothing to detach */
        }
        try {
          document.removeEventListener("visibilitychange", refresh);
        } catch (error) {
          /* nothing to detach */
        }
      };
    }

    function setSetting(name, value) {
      if (!(name in DEFAULT_SETTINGS)) return;
      if (typeof value !== typeof DEFAULT_SETTINGS[name]) return;
      if (name === "longtaskThresholdMs" && !isValidLongtaskThreshold(value)) return;
      if (name === "soundVolume" && !isValidSoundVolume(value)) return;
      if (name === "customSound") {
        if (!isValidCustomSound(value)) return;
        if (value !== null) value = { name: value.name, file: value.file };
      }
      if (name === "templates") {
        var nextTemplates = normalizeTemplateSettings(value);
        if (!nextTemplates) return;
        if (JSON.stringify(settingsState.templates) === JSON.stringify(nextTemplates)) return;
        value = nextTemplates;
      }
      if (name === "customSound") {
        if (JSON.stringify(settingsState.customSound) === JSON.stringify(value)) return;
      } else if (settingsState[name] === value) return;
      var next = {};
      for (var key in settingsState) next[key] = settingsState[key];
      next[name] = value;
      settingsState = next;
      saveSettings();
      emit(settingsListeners);
      if (name === "native" && value === true) armPermissionRequest();
      if (name === "debug") syncHostDebug(value);
      if (name === "retentionDays") syncHostDebug(settingsState.debug);
      pushSettingsToHost(next);
      checkLongtasks(Date.now());
    }
    /* ── toast store ──────────────────────────────────────────────────── */

    var toasts = [];
    var toastListeners = new Set();
    var toastTimers = new Map();
    var perSessionCounter = {};

    var toastsObservable = {
      getSnapshot: function () {
        return toasts;
      },
      subscribe: function (listener) {
        toastListeners.add(listener);
        return function () {
          toastListeners.delete(listener);
        };
      }
    };

    function armTimer(key, ms) {
      disarmTimer(key);
      if (!(ms > 0)) return;
      toastTimers.set(
        key,
        setTimeout(function () {
          toastTimers.delete(key);
          dismissToast(key);
        }, ms)
      );
      /* a pending toast timer must not keep a Node test process alive */
      var timer = toastTimers.get(key);
      if (timer && typeof timer.unref === "function") timer.unref();
    }

    function disarmTimer(key) {
      var timer = toastTimers.get(key);
      if (timer !== undefined) {
        clearTimeout(timer);
        toastTimers.delete(key);
      }
    }

    function toastLingerMs(kind) {
      return kind === "ask" || kind === "approval" ? ASK_LINGER_MS : Math.max(0, settingsState.durationMs);
    }

    function pushToast(kind, sessionId, title, detail, body) {
      var count = (perSessionCounter[sessionId] | 0) + 1;
      perSessionCounter[sessionId] = count;
      var toast = {
        key: String(sessionId) + "#" + kind + "#" + count,
        kind: kind,
        sessionId: sessionId,
        title: title,
        at: Date.now(),
        leaving: false
      };
      if (detail !== undefined) toast.detail = detail;
      if (body !== undefined) toast.body = body;
      var next = [];
      for (var i = 0; i < toasts.length; i++) {
        var existing = toasts[i];
        /* one live toast per (session, kind): the newest replaces the old */
        if (existing.sessionId === sessionId && existing.kind === kind) {
          disarmTimer(existing.key);
        } else {
          next.push(existing);
        }
      }
      next.push(toast);
      while (next.length > MAX_TOASTS) {
        disarmTimer(next[0].key);
        next.shift();
      }
      toasts = next;
      emit(toastListeners);
      var linger = toastLingerMs(kind);
      armTimer(toast.key, linger);
      return toast;
    }

    /** Two-phase dismissal: mark leaving (for the exit animation), then drop. */
    function dismissToast(key) {
      var found = null;
      for (var i = 0; i < toasts.length; i++) {
        if (toasts[i].key === key) {
          found = toasts[i];
          break;
        }
      }
      if (found === null || found.leaving) return;
      disarmTimer(key);
      retractHostToasts(found.sessionId, [found.kind]);
      toasts = toasts.map(function (toast) {
        if (toast.key !== key) return toast;
        var clone = {};
        for (var name in toast) clone[name] = toast[name];
        clone.leaving = true;
        return clone;
      });
      emit(toastListeners);
      var timer = setTimeout(function () {
        toasts = toasts.filter(function (toast) {
          return toast.key !== key;
        });
        emit(toastListeners);
      }, LEAVE_MS);
      if (timer && typeof timer.unref === "function") timer.unref();
    }

    function dismissToasts(sessionId, kinds) {
      var snapshot = toasts.slice();
      for (var i = 0; i < snapshot.length; i++) {
        var toast = snapshot[i];
        if (toast.sessionId !== sessionId) continue;
        if (kinds !== null && kinds.indexOf(toast.kind) < 0) continue;
        dismissToast(toast.key);
      }
      /* The OS card carries the same message, so it has to go at the same
       * moment; otherwise the in-app toast disappears while the system card
       * lingers on screen — the "must click it away" complaint. Kinds are
       * honoured so retiring a finished card never takes an unanswered
       * question's card down with it. Also covers a shell where the in-app
       * toast is switched off but the system notification is on: there is
       * then no in-app toast to dismiss, only the OS card. */
      retractHostToasts(sessionId, kinds);
    }

    /* ── transition tracking over uiSession.sessionStatus ─────────────── */

    /**
     * Previous status row per session: { running, pending, pendingKind, unread }.
     * running is tri-state: true / false, or null when the snapshot does not
     * establish it (undefined is unknown, never false).
     * `pending` is the pendingInteraction kind + key signature (null when there
     * is none), so a same-slot switch is seen as a change, not a bool flip.
     * Null until the first snapshot arrives — the first snapshot is only a
     * baseline; reminders fire on observed transitions, never on load.
     */
    var prevStatus = null;

    function statusRow(status) {
      var pending = status && status.pendingInteraction;
      var hasPending = !!pending && typeof pending === "object";
      return {
        running: status && typeof status.running === "boolean" ? status.running : null,
        pending: hasPending
          ? String(pending.kind == null ? "" : pending.kind) + "\u0000" + String(pending.key == null ? "" : pending.key)
          : null,
        pendingKind: hasPending ? String(pending.kind == null ? "" : pending.kind) : null,
        unread: !!(status && status.completionUnread)
      };
    }

    function pendingToastKind(pendingKind) {
      return pendingKind === "approval" ? "approval" : "ask";
    }

    function pendingEventKind(pendingKind) {
      if (pendingKind === "approval" || pendingKind === "plan-review" || pendingKind === "question") return pendingKind;
      return null;
    }

    function pendingDetail(pending) {
      return {
        toolName: pending && pending.toolName,
        displayReason: pending && pending.displayReason,
        reason: pending && pending.reason
      };
    }

    /**
     * Long-task timer state for one session's current continuous running
     * segment: baseMs is the frozen active time, since is when the current
     * active stretch began (null while a pendingInteraction pauses it), and
     * notified records whether this segment has already reminded once.
     */
    var longtaskStates = new Map();

    function longtaskElapsedMs(state, now) {
      return state.baseMs + (state.since === null ? 0 : Math.max(0, now - state.since));
    }

    function noteLongtask(sessionId, status, now) {
      var state = longtaskStates.get(sessionId);
      var running = status && typeof status.running === "boolean" ? status.running : null;
      var pending = !!(status && status.pendingInteraction && typeof status.pendingInteraction === "object");
      if (running === false) {
        if (state !== undefined) longtaskStates.delete(sessionId);
        return;
      }
      if (state === undefined) {
        if (running !== true) return;
        longtaskStates.set(sessionId, { baseMs: 0, since: pending ? null : now, notified: false });
        return;
      }
      if (pending) {
        if (state.since !== null) {
          state.baseMs += Math.max(0, now - state.since);
          state.since = null;
        }
        return;
      }
      if (state.since === null) state.since = now;
    }

    function checkLongtasks(now) {
      if (disposed) return;
      longtaskStates.forEach(function (state, sessionId) {
        if (state.notified) return;
        if (state.since === null) return;
        var elapsed = longtaskElapsedMs(state, now);
        if (elapsed >= settingsState.longtaskThresholdMs && eventSwitchAllows("longtask")) {
          state.notified = true;
          announce("longtask", sessionId, undefined, { durationMs: elapsed });
        }
      });
    }

    function reconcile(statusMap) {
      if (!statusMap || typeof statusMap.forEach !== "function") return;
      var now = Date.now();
      if (prevStatus === null) {
        prevStatus = new Map();
        statusMap.forEach(function (status, id) {
          prevStatus.set(id, statusRow(status));
          noteLongtask(id, status, now);
        });
        checkLongtasks(now);
        return;
      }
      var seen = new Set();
      statusMap.forEach(function (status, id) {
        seen.add(id);
        var was = prevStatus.get(id);
        var row = statusRow(status);
        noteLongtask(id, status, now);
        if (was === undefined) {
          /* a session that appeared mid-run: baseline only, no toast */
          prevStatus.set(id, row);
          return;
        }
        if (was.pending !== row.pending) {
          /* kind + key signature changed: retire what the old signature put
           * on screen first, then announce the new kind if its switch is on. */
          if (was.pending !== null) dismissToasts(id, [pendingToastKind(was.pendingKind)]);
          if (row.pending !== null) {
            var nextPendingKind = pendingEventKind(row.pendingKind);
            if (nextPendingKind) announce(nextPendingKind, id, undefined, pendingDetail(status.pendingInteraction));
          }
        }
        if (was.running === true && row.running === false && row.pending === null) {
          announce("done", id);
        }
        if (was.unread && !row.unread) {
          /* the user has viewed the session: retire its finished toast */
          dismissToasts(id, ["done"]);
        }
        prevStatus.set(id, row);
      });
      var gone = [];
      prevStatus.forEach(function (row, id) {
        if (!seen.has(id)) gone.push(id);
      });
      for (var i = 0; i < gone.length; i++) {
        /* the session left the status map (archived or cleared): an
         * unanswered question no longer exists, while a finished toast can
         * simply run out its timer. */
        var goneRow = prevStatus.get(gone[i]);
        if (goneRow && goneRow.pending !== null) dismissToasts(gone[i], [pendingToastKind(goneRow.pendingKind)]);
        prevStatus.delete(gone[i]);
        longtaskStates.delete(gone[i]);
      }
      checkLongtasks(now);
    }

    /* ── announcement: toast + chime + native notification ────────────── */

    var ctxRef = null;
    var disposed = false;

    function optionalService(name) {
      try {
        if (ctxRef && typeof ctxRef.get === "function") return ctxRef.get(name);
      } catch (error) {
        /* the service is simply absent */
      }
      return null;
    }

    function sessionRows() {
      try {
        var sessions = optionalService("sessions");
        if (!sessions || !sessions.list) return null;
        return sessions.list.getSnapshot() || null;
      } catch (error) {
        return null;
      }
    }

    function titleOf(sessionId) {
      var fallback = String(sessionId);
      if (fallback.length > 14) fallback = "…" + fallback.slice(-8);
      try {
        var snapshot = sessionRows();
        var row = snapshot && snapshot.byId ? snapshot.byId[sessionId] : null;
        if (row) {
          var title = row.displayTitle || row.title;
          if (title) return title;
        }
      } catch (error) {
        /* titles are cosmetic; fall back to the id */
      }
      return fallback;
    }

    function previewSessionId() {
      try {
        var snapshot = sessionRows();
        if (snapshot && snapshot.ids && snapshot.ids.length > 0) return snapshot.ids[0];
      } catch (error) {
        /* any session id is fine for a preview */
      }
      return "preview";
    }

    function pageActive() {
      try {
        if (typeof document === "undefined") return true;
        var focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
        return focused && document.visibilityState !== "hidden";
      } catch (error) {
        return true;
      }
    }

    var EVENT_SWITCH_KEYS = { approval: "approval", "plan-review": "plan-review", question: "question", longtask: "longtask" };

    /** Event-level master switch: false keeps the whole event out of announce. */
    function eventSwitchAllows(event) {
      var key = EVENT_SWITCH_KEYS[event];
      if (!key) return true;
      return settingsState[key] !== false;
    }

    /** The toast's visual kind for one event type. */
    function toastKindForEvent(event) {
      if (event === "approval") return "approval";
      if (event === "longtask") return "longtask";
      if (event === "plan-review" || event === "question") return "ask";
      return "done";
    }

    /** @param force - preview path: show the toast even while the user has the
     *  in-app toasts switched off, so the preview button always previews. */
    function announce(kind, sessionId, force, detail) {
      if (disposed) return;
      var event = kind === "ask" ? "question" : kind;
      if (force !== true && !eventSwitchAllows(event)) return;
      var settings = settingsState;
      var c = copy();
      var rendered = renderNotification(event, sessionId, detail, c);
      var toastKind = toastKindForEvent(event);
      if (settings.toast || force === true) pushToast(toastKind, sessionId, rendered.title, detail, rendered.body);
      chime(toastKind);
      /* A native notification is only worth it when the page cannot be seen:
       * the in-app toast covers the focused case. */
      if (settings.native && !pageActive()) nativeNotify(toastKind, rendered.title, sessionId, c, detail, rendered.body);
    }

    /* native notifications, best effort in every direction */

    function permissionState() {
      try {
        if (typeof Notification === "undefined") return "unsupported";
        return Notification.permission;
      } catch (error) {
        return "unsupported";
      }
    }

    /**
     * A Windows toast tag is capped by the platform at a few dozen characters;
     * past that limit Chromium constructs the Notification but the OS never
     * displays it. Session ids are UUIDs, so the old full-id tag silently
     * suppressed every native reminder. Hash the session id to a short,
     * stable tag instead: same session replaces its old toast, different
     * sessions never collide in practice.
     *
     * @param sessionId - session whose native toast should be replaced.
     * @returns a compact, stable tag safe for every notification backend.
     */
    function notificationTag(sessionId) {
      var text = String(sessionId);
      var hash = 5381;
      for (var i = 0; i < text.length; i++) {
        hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
      }
      return PACKAGE_ID + ":" + hash.toString(36);
    }

    var activeNotifications = new Map();
    var nativeNotifySeq = 0;

    /**
     * Host toasts currently on screen, keyed by the tag the host was given.
     *
     * The host enforces the dwell time itself, but a reminder can stop being
     * relevant much earlier (the question was answered, the session was
     * opened). Those paths must retract the card, otherwise "8 seconds" would
     * be a floor rather than the setting the user chose.
     */
    var liveHostToasts = new Map();

    function retractHostToast(tag) {
      if (!tag) return Promise.resolve(false);
      var entry = liveHostToasts.get(tag);
      liveHostToasts.delete(tag);
      if (!canUseHostToast()) return Promise.resolve(false);
      /* A card that is gone can no longer be clicked, so it must not leave a
       * pending "next focus opens that session" behind. */
      if (entry && pendingNativeSession === entry.sessionId) {
        pendingNativeSession = null;
      }
      return postHostJson(DISMISS_PATH, { tag: tag }, DISMISS_WAIT_MS).then(function (body) {
        return !!(body && body.removed);
      }, function () {
        return false;
      });
    }

    /**
     * Retract the host toasts that belong to one session.
     *
     * @param sessionId - the session whose cards should go.
     * @param kinds - null for every kind, or the kinds that stopped being
     *   relevant (a finished card must not take an unanswered one with it).
     */
    function retractHostToasts(sessionId, kinds) {
      var doomed = [];
      var now = Date.now();
      liveHostToasts.forEach(function (entry, tag) {
        /* The host already took this one down on its own timer; forget it. */
        if (entry.expiresAt <= now) {
          liveHostToasts.delete(tag);
          return;
        }
        if (entry.sessionId !== String(sessionId)) return;
        if (kinds && kinds.indexOf(entry.kind) < 0) return;
        doomed.push(tag);
      });
      for (var i = 0; i < doomed.length; i++) retractHostToast(doomed[i]);
    }

    /** Retract every host toast, regardless of session. */
    function retractAllHostToasts() {
      var doomed = [];
      liveHostToasts.forEach(function (entry, tag) {
        doomed.push(tag);
      });
      for (var i = 0; i < doomed.length; i++) retractHostToast(doomed[i]);
    }

    function pageState() {
      return {
        visibilityState: typeof document !== "undefined" ? document.visibilityState : "unknown",
        hasFocus: typeof document !== "undefined" && typeof document.hasFocus === "function" ? document.hasFocus() : null
      };
    }

    function clearActiveNotifications() {
      retractAllHostToasts();
      activeNotifications.forEach(function (entry) {
        if (!entry) return;
        try {
          entry.notification.close();
        } catch (error) {
          /* already closed */
        }
      });
      activeNotifications.clear();
    }

    /**
     * Every reminder gets its OWN tag, never the session's stable one.
     *
     * A repeated tag makes Windows replace the entry already sitting in the
     * Action Center, and Chromium then reports the fresh object as dismissed
     * a few milliseconds after it showed (measured: close at 18-303ms with
     * afterClick:false). The replacement card stays in the Action Center but
     * its JS object is gone, so clicking it later does nothing at all. With a
     * per-instance tag no card is ever replaced, and every card that is still
     * on screen still has a live click handler.
     *
     * @param sessionId - session whose reminder this tag belongs to.
     * @param seq - per-page monotonic reminder number.
     * @returns the instance tag, short enough for the Windows toast cap.
     */
    function notificationInstanceTag(sessionId, seq) {
      return notificationTag(sessionId) + "-" + seq.toString(36);
    }

    /** Windows keeps a card clickable only while its JS object is alive, so
     *  the oldest live reminders are retired beyond this count instead of
     *  letting references grow without bound. */
    var MAX_ACTIVE_NOTIFICATIONS = 40;

    function retireOldestNotification() {
      if (activeNotifications.size < MAX_ACTIVE_NOTIFICATIONS) return;
      var oldestKey = null;
      var oldestEntry = null;
      activeNotifications.forEach(function (entry, key) {
        if (oldestEntry === null || entry.id < oldestEntry.id) {
          oldestEntry = entry;
          oldestKey = key;
        }
      });
      if (oldestKey === null) return;
      activeNotifications.delete(oldestKey);
      debugLog("native-notify-evicted", {
        id: oldestEntry.id,
        tag: oldestKey,
        sessionId: oldestEntry.sessionId,
        reason: "active-limit"
      });
      try {
        oldestEntry.notification.close();
      } catch (error) {
        /* already closed */
      }
    }

    /* Windows: ask the host for a WinRT reminder toast. The Desktop page uses
     * dsh-app:, which cannot register a Service Worker, so a page Notification
     * cannot suppress Chromium's automatic Close button. Other platforms keep
     * the ordinary page path. */
    function canUseHostToast() {
      try {
        if (!canUseHostSound()) return false;
        if (typeof navigator === "undefined") return false;
        var platform = navigator.userAgentData && navigator.userAgentData.platform || "";
        return /windows/i.test(String(platform) + " " + String(navigator.userAgent || ""));
      } catch (error) {
        return false;
      }
    }

    var pendingNativeSession = null;
    var pendingNativeAt = 0;

    /**
     * A host toast activates dsh://open, which only raises the window. The
     * page knows which reminder it asked for, so its next focus opens that
     * session. The short window keeps a later manual focus from replaying an
     * old reminder.
     */
    function armHostToastActivation() {
      if (!canUseHostToast() || typeof window === "undefined" || typeof window.addEventListener !== "function") {
        return function () {};
      }
      var activate = function () {
        if (pendingNativeSession === null) return;
        if (Date.now() - pendingNativeAt > NATIVE_PENDING_MS) {
          pendingNativeSession = null;
          return;
        }
        var sessionId = pendingNativeSession;
        pendingNativeSession = null;
        debugLog("notification-click-start", { backend: "host-toast", sessionId: sessionId });
        /* The card has been acted on: take it down now instead of leaving it
         * on screen for the rest of its dwell time. */
        retractHostToasts(sessionId, null);
        raiseDesktopWindow().catch(function () {
          return false;
        }).then(function (raised) {
          try {
            window.focus();
            openSession(sessionId);
          } catch (error) {
            /* navigation remains best effort, matching the page notification */
          }
          debugLog("notification-click-nav-done", {
            backend: "host-toast",
            raised: !!raised,
            sessionId: sessionId
          });
        });
      };
      var onVisibility = function () {
        try {
          if (document.visibilityState === "visible") activate();
        } catch (error) {
          /* a page without a document has no activation to deliver */
        }
      };
      window.addEventListener("focus", activate);
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", onVisibility);
      }
      return function () {
        try {
          window.removeEventListener("focus", activate);
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("visibilitychange", onVisibility);
          }
        } catch (error) {
          /* the window is already gone */
        }
      };
    }

    /**
     * How long the HOST should leave a native card on screen.
     *
     * The settings' "toast duration" is the user's answer to "how long should
     * this reminder stay visible", and the OS card is the reminder they
     * actually see when the window is not focused. Before this, the value was
     * only read for the in-app card and the host was told nothing, so a
     * `scenario="reminder"` card stayed until it was clicked away — the exact
     * "permanent popup" complaint. "Until dismissed" (0) stays 0.
     *
     * @param kind - "done" or "ask".
     * @returns milliseconds, 0 meaning "keep it until the client retracts it".
     */
    function nativeLifetimeMs(kind) {
      /* Both kinds follow the same setting. The user's complaint was that the
       * system card outlived the configured dwell; giving the two kinds
       * different rules here would just reintroduce it for "awaiting answer"
       * reminders, which were the ones still sitting on screen. The durable
       * copy of an unanswered question is the in-app card (ten-minute linger
       * plus the session's status dot), so the OS card can be the transient
       * heads-up. */
      var configured = settingsState.durationMs;
      return configured > 0 ? configured : 0;
    }

    function notificationBadge(kind, c) {
      if (kind === "approval") return c.approvalBadge;
      if (kind === "longtask") return c.longtaskBadge;
      if (kind === "ask") return c.askBadge;
      return c.doneBadge;
    }

    function defaultToastMessage(kind, c, detail) {
      if (kind === "approval") return approvalMessage(detail, c);
      if (kind === "longtask") return longtaskMessage(detail, c);
      if (kind === "ask") return c.askMsg;
      return c.doneMsg;
    }

    function notificationMessage(kind, c, detail, bodyText) {
      var message = bodyText === undefined || bodyText === null ? defaultToastMessage(kind, c, detail) : bodyText;
      return notificationBadge(kind, c) + " — " + message;
    }

    function hostNotify(kind, title, sessionId, c, detail, bodyText) {
      var notifyId = ++nativeNotifySeq;
      var tag = notificationInstanceTag(sessionId, notifyId);
      var lifetimeMs = nativeLifetimeMs(kind);
      /* A new reminder for the same event supersedes the card already on
       * screen; two cards for one event is exactly the clutter this plugin
       * exists to avoid. This covers the native-only case too (in-app toast
       * switched off), where nothing else would retract the old card. */
      retractHostToasts(sessionId, [kind]);
      return postHostJson(
        NOTIFY_PATH,
        {
          title: "DSH · " + title,
          body: notificationMessage(kind, c, detail, bodyText),
          action: c.nativeOpen,
          sessionId: String(sessionId),
          kind: kind,
          tag: tag,
          lifetimeMs: lifetimeMs
        },
        NOTIFY_WAIT_MS
      ).then(function (result) {
        if (!result || !result.shown) return false;
        pendingNativeSession = String(sessionId);
        pendingNativeAt = Date.now();
        liveHostToasts.set(tag, {
          sessionId: String(sessionId),
          kind: kind,
          /* The host retracts it on this deadline; a local entry that outlives
           * it would only ever produce a no-op dismiss request. */
          expiresAt: lifetimeMs > 0 ? Date.now() + lifetimeMs : Number.POSITIVE_INFINITY
        });
        debugLog("native-notify-created", {
          id: notifyId,
          tag: tag,
          kind: kind,
          sessionId: sessionId,
          lifetimeMs: lifetimeMs,
          backend: "host-toast"
        });
        return true;
      });
    }

    function nativeNotify(kind, title, sessionId, c, detail, bodyText) {
      if (!canUseHostToast()) return pageNotify(kind, title, sessionId, c, detail, bodyText);
      hostNotify(kind, title, sessionId, c, detail, bodyText).then(function (shown) {
        if (!shown) pageNotify(kind, title, sessionId, c, detail, bodyText);
      }, function () {
        pageNotify(kind, title, sessionId, c, detail, bodyText);
      });
      return true;
    }

    function pageNotify(kind, title, sessionId, c, detail, bodyText) {
      try {
        if (typeof Notification === "undefined") {
          debugLog("native-notify-skipped", { kind: kind, sessionId: sessionId, reason: "unsupported" });
          return false;
        }
        if (Notification.permission !== "granted") {
          debugLog("native-notify-skipped", {
            kind: kind,
            sessionId: sessionId,
            reason: "permission-" + String(Notification.permission)
          });
          return false;
        }
        var notifyId = ++nativeNotifySeq;
        var createdAt = Date.now();
        var tag = notificationInstanceTag(sessionId, notifyId);
        retireOldestNotification();

        /* requireInteraction keeps the banner on screen until the user acts.
         * Without it Windows collapses the toast into the Action Center after
         * a few seconds, Chromium reports the object as closed (measured:
         * 6.7-8.0s), and a later click on the still-visible card reaches no
         * handler at all. */
        var notification = new Notification("DSH · " + title, {
          body: notificationMessage(kind, c, detail, bodyText),
          tag: tag,
          requireInteraction: true,
          /* the chime already speaks (via host winmm or WebAudio); keep the OS toast silent */
          silent: true
        });

        var clicked = false;
        var entry = { id: notifyId, sessionId: sessionId, notification: notification };
        activeNotifications.set(tag, entry);

        function releaseEntry() {
          if (activeNotifications.get(tag) === entry) {
            activeNotifications.delete(tag);
          }
        }

        /* Same dwell rule as the host path: a finished-task reminder goes away
         * when the user asked it to, instead of waiting to be clicked. */
        var lifetimeMs = nativeLifetimeMs(kind);
        if (lifetimeMs > 0) {
          var closeTimer = setTimeout(function () {
            try {
              notification.close();
            } catch (error) {
              /* already closed */
            }
          }, lifetimeMs);
          if (closeTimer && typeof closeTimer.unref === "function") closeTimer.unref();
        }

        var createdState = pageState();
        debugLog("native-notify-created", {
          id: notifyId,
          tag: tag,
          kind: kind,
          sessionId: sessionId,
          activeCount: activeNotifications.size,
          visibilityState: createdState.visibilityState,
          hasFocus: createdState.hasFocus
        });

        notification.onshow = function () {
          var state = pageState();
          debugLog("native-notify-show", {
            id: notifyId,
            tag: tag,
            sessionId: sessionId,
            ageMs: Date.now() - createdAt,
            visibilityState: state.visibilityState,
            hasFocus: state.hasFocus
          });
        };

        notification.onerror = function () {
          releaseEntry();
          var state = pageState();
          debugLog("native-notify-error", {
            id: notifyId,
            tag: tag,
            sessionId: sessionId,
            ageMs: Date.now() - createdAt,
            visibilityState: state.visibilityState,
            hasFocus: state.hasFocus
          });
        };

        notification.onclose = function () {
          releaseEntry();
          var state = pageState();
          debugLog("native-notify-close", {
            id: notifyId,
            tag: tag,
            sessionId: sessionId,
            ageMs: Date.now() - createdAt,
            afterClick: clicked,
            visibilityState: state.visibilityState,
            hasFocus: state.hasFocus
          });
        };

        notification.onclick = function () {
          var clickedAt = Date.now();
          clicked = true;
          releaseEntry();
          var clickState = pageState();
          debugLog("notification-click-start", {
            id: notifyId,
            tag: tag,
            sessionId: sessionId,
            ageMs: clickedAt - createdAt,
            visibilityState: clickState.visibilityState,
            hasFocus: clickState.hasFocus
          });
          /* Raise the real window FIRST, then navigate: the Host's Win32
           * activation is what un-minimizes the BrowserWindow and gives it the
           * OS foreground, and doing it before the session switch means the
           * user sees the conversation they asked for, already in front. */
          raiseDesktopWindow()
            .catch(function () {
              return false;
            })
            .then(function (raised) {
              var focusState = pageState();
              debugLog("notification-click-focus-done", {
                id: notifyId,
                sessionId: sessionId,
                raised: !!raised,
                elapsedMs: Date.now() - clickedAt,
                visibilityState: focusState.visibilityState,
                hasFocus: focusState.hasFocus
              });
              try {
                window.focus();
                openSession(sessionId);
              } catch (error) {
                /* best effort */
              }
              var navState = pageState();
              debugLog("notification-click-nav-done", {
                id: notifyId,
                sessionId: sessionId,
                elapsedMs: Date.now() - clickedAt,
                visibilityState: navState.visibilityState,
                hasFocus: navState.hasFocus
              });
              if (settingsState.debug && typeof setTimeout === "function") {
                var checkTimer = setTimeout(function () {
                  var afterState = pageState();
                  debugLog("notification-click-after-500ms", {
                    id: notifyId,
                    sessionId: sessionId,
                    visibilityState: afterState.visibilityState,
                    hasFocus: afterState.hasFocus
                  });
                }, 500);
                if (checkTimer && typeof checkTimer.unref === "function") checkTimer.unref();
              }
              try {
                notification.close();
              } catch (error) {
                /* already closed */
              }
            });
        };

        return true;
      } catch (error) {
        debugLog("native-notify-failed", {
          kind: kind,
          sessionId: sessionId,
          error: error && error.message ? error.message : String(error)
        });
        /* the OS may refuse notifications entirely; the toast still showed */
        return false;
      }
    }

    function requestNativePermission() {
      try {
        if (typeof Notification === "undefined") return "unsupported";
        if (typeof Notification.requestPermission === "function") {
          var settled = Notification.requestPermission();
          if (settled && typeof settled.then === "function") {
            settled.then(
              function () {},
              function () {}
            );
          }
        }
        return Notification.permission;
      } catch (error) {
        return "unsupported";
      }
    }

    /** Ask for permission on the first user gesture, once, and only while
     * native notifications are enabled (browsers require a gesture). */
    function armPermissionRequest() {
      try {
        if (!settingsState.native) return;
        if (typeof Notification === "undefined") return;
        if (Notification.permission !== "default") return;
        if (typeof document === "undefined") return;
        document.addEventListener(
          "pointerdown",
          function () {
            requestNativePermission();
          },
          { once: true, capture: true }
        );
      } catch (error) {
        /* best effort */
      }
    }

    /* the chime: a short two-tone (done) / three-beat (ask) pattern */

    var audioContext = null;

    function ensureAudioContext() {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      if (audioContext === null) audioContext = new Ctor();
      return audioContext;
    }

    /** Pre-unlock WebAudio on the first user gesture for non-host fallbacks. */
    function armAudioUnlock() {
      try {
        if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
          return function () {};
        }
        var active = true;
        var detach = function () {
          if (!active) return;
          active = false;
          if (typeof document.removeEventListener === "function") {
            document.removeEventListener("pointerdown", onGesture, true);
            document.removeEventListener("keydown", onGesture, true);
          }
        };
        var onGesture = function () {
          try {
            if (!settingsState.sound || disposed) return;
            var ctx = ensureAudioContext();
            if (!ctx) {
              detach();
              return;
            }
            if (ctx.state === "running") {
              detach();
              return;
            }
            if (ctx.state === "suspended" && typeof ctx.resume === "function") {
              var settled = ctx.resume();
              if (settled && typeof settled.then === "function") {
                settled.then(
                  function () {
                    if (audioContext && audioContext.state === "running") detach();
                  },
                  function () {}
                );
              } else if (ctx.state === "running") {
                detach();
              }
            }
          } catch (error) {
            /* autoplay policy or missing audio device */
          }
        };
        document.addEventListener("pointerdown", onGesture, true);
        document.addEventListener("keydown", onGesture, true);
        return detach;
      } catch (error) {
        return function () {};
      }
    }

    function currentSoundVolume() {
      return isValidSoundVolume(settingsState.soundVolume) ? settingsState.soundVolume : 100;
    }

    function customSoundFile() {
      var cs = settingsState.customSound;
      if (cs && typeof cs === "object" && typeof cs.file === "string" && cs.file) return cs.file;
      return null;
    }

    function scheduleChimePattern(kind, volume) {
      if (!audioContext || audioContext.state !== "running") return;
      var vol = typeof volume === "number" ? volume : currentSoundVolume();
      if (vol <= 0) return;
      var start = audioContext.currentTime;
      var pattern =
        kind === "ask"
          ? [[880.0, 0.0, 0.09], [1108.73, 0.13, 0.09], [880.0, 0.26, 0.11]]
          : [[987.77, 0.0, 0.11], [1318.51, 0.13, 0.18]];
      for (var i = 0; i < pattern.length; i++) {
        tone(pattern[i][0], start + pattern[i][1], pattern[i][2], vol);
      }
    }

    var customAudioBufferCache = {};

    function startWebAudioBuffer(ctx, buffer, volume) {
      var source = ctx.createBufferSource();
      source.buffer = buffer;
      var gain = ctx.createGain();
      if (gain && gain.gain && typeof gain.gain === "object") gain.gain.value = volume / 100;
      source.connect(gain);
      gain.connect(ctx.destination);
      if (typeof source.start === "function") source.start(0);
    }

    function decodeAudioBuffer(ctx, arrayBuffer) {
      return new Promise(function (resolve, reject) {
        var result = ctx.decodeAudioData(arrayBuffer, resolve, reject);
        if (result && typeof result.then === "function") result.then(resolve, reject);
      });
    }

    function playWebAudioCustomSound(ctx, file, volume, kind) {
      try {
        if (typeof ctx.decodeAudioData !== "function" || typeof ctx.createBufferSource !== "function") return false;
        var cached = customAudioBufferCache[file];
        if (cached) {
          startWebAudioBuffer(ctx, cached, volume);
          return true;
        }
        if (typeof fetch !== "function") return false;
        fetch(SOUND_CUSTOM_PATH + "?file=" + encodeURIComponent(file), { cache: "no-store" })
          .then(function (response) {
            if (!response || response.ok === false || typeof response.arrayBuffer !== "function") return null;
            return response.arrayBuffer();
          })
          .then(function (arrayBuffer) {
            if (!arrayBuffer) return null;
            return decodeAudioBuffer(ctx, arrayBuffer);
          })
          .then(function (decoded) {
            if (!decoded) return;
            customAudioBufferCache[file] = decoded;
            if (!disposed && settingsState.sound) startWebAudioBuffer(ctx, decoded, volume);
          })
          .catch(function () {
            try {
              scheduleChimePattern(kind, volume);
            } catch (error) {
              /* a broken fallback never breaks the notification */
            }
          });
        return true;
      } catch (error) {
        return false;
      }
    }

    function startWebAudioChime(ctx, kind) {
      var volume = currentSoundVolume();
      var file = customSoundFile();
      if (file && playWebAudioCustomSound(ctx, file, volume, kind)) return;
      scheduleChimePattern(kind, volume);
    }

    function playWebAudioChime(kind) {
      try {
        if (disposed || !settingsState.sound) return;
        var ctx = ensureAudioContext();
        if (!ctx) return;
        if (ctx.state === "running") {
          startWebAudioChime(ctx, kind);
          return;
        }
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
          var settled = ctx.resume();
          if (settled && typeof settled.then === "function") {
            settled.then(
              function () {
                if (!disposed && settingsState.sound && audioContext && audioContext.state === "running") {
                  startWebAudioChime(ctx, kind);
                }
              },
              function () {}
            );
          } else if (ctx.state === "running") {
            startWebAudioChime(ctx, kind);
          }
        }
      } catch (error) {
        /* a broken chime never breaks the notification */
      }
    }

    function ascii4(bytes, offset) {
      return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    }

    function readWavFormatBytes(input) {
      try {
        var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        if (bytes.length < 44) return null;
        if (ascii4(bytes, 0) !== "RIFF" || ascii4(bytes, 8) !== "WAVE") return null;
        var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        var offset = 12;
        var fmt = null;
        var dataOffset = -1;
        var dataSize = 0;
        while (offset + 8 <= bytes.length) {
          var id = ascii4(bytes, offset);
          var size = view.getUint32(offset + 4, true);
          var body = offset + 8;
          if (size > bytes.length - body) return null;
          if (id === "fmt " && size >= 16) {
            fmt = {
              audioFormat: view.getUint16(body, true),
              channels: view.getUint16(body + 2, true),
              sampleRate: view.getUint32(body + 4, true),
              byteRate: view.getUint32(body + 8, true),
              blockAlign: view.getUint16(body + 12, true),
              bitsPerSample: view.getUint16(body + 14, true)
            };
          } else if (id === "data" && dataOffset < 0) {
            dataOffset = body;
            dataSize = size;
          }
          offset = body + size + (size % 2);
        }
        if (!fmt || dataOffset < 0 || dataSize === 0 || fmt.blockAlign === 0 || fmt.byteRate === 0) return null;
        return {
          audioFormat: fmt.audioFormat,
          channels: fmt.channels,
          sampleRate: fmt.sampleRate,
          byteRate: fmt.byteRate,
          blockAlign: fmt.blockAlign,
          bitsPerSample: fmt.bitsPerSample,
          dataOffset: dataOffset,
          dataSize: dataSize,
          durationSec: dataSize / fmt.byteRate
        };
      } catch (error) {
        return null;
      }
    }

    function validateCustomSoundBytes(input) {
      try {
        var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        if (bytes.length > CUSTOM_SOUND_MAX_BYTES) return { ok: false, reason: "too-large" };
        var info = readWavFormatBytes(bytes);
        if (!info) return { ok: false, reason: "malformed" };
        if (info.audioFormat !== 1) return { ok: false, reason: "not-pcm" };
        if (info.bitsPerSample !== 16) return { ok: false, reason: "not-16-bit" };
        if (info.channels !== 1 && info.channels !== 2) return { ok: false, reason: "bad-channels" };
        if (info.sampleRate !== 44100 && info.sampleRate !== 48000) return { ok: false, reason: "bad-sample-rate" };
        if (info.blockAlign !== info.channels * 2 || info.byteRate !== info.sampleRate * info.blockAlign) return { ok: false, reason: "malformed" };
        if (info.durationSec > CUSTOM_SOUND_MAX_SECONDS + 1e-9) return { ok: false, reason: "too-long" };
        return { ok: true, info: info };
      } catch (error) {
        return { ok: false, reason: "malformed" };
      }
    }

    function soundReasonText(reason, c) {
      var names = c || copy();
      if (reason === "too-large") return names.soundErrorSize;
      if (reason === "too-long") return names.soundErrorDuration;
      if (reason === "read") return names.soundErrorRead;
      return names.soundErrorType;
    }

    function soundFileIssue(file, c) {
      if (!file || typeof file.name !== "string" || !/\.wav$/i.test(file.name)) return c.soundErrorType;
      if (typeof file.size === "number" && file.size > CUSTOM_SOUND_MAX_BYTES) return c.soundErrorSize;
      return "";
    }

    function bytesToBase64(bytes) {
      try {
        if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
      } catch (error) {
        /* fall through to the browser encoder */
      }
      var binary = "";
      for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    }

    function canUseHostSound() {
      try {
        if (typeof window === "undefined" || !window.location) return false;
        var proto = String(window.location.protocol || "");
        var host = String(window.location.hostname || "").toLowerCase();
        if (proto === "dsh-app:") return true;
        return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
      } catch (error) {
        return false;
      }
    }

    function playHostSound(kind) {
      if (!canUseHostSound()) return Promise.resolve(false);
      var normalizedKind = kind === "ask" || kind === "approval" ? "ask" : "done";
      var payload = { kind: normalizedKind };
      var volume = currentSoundVolume();
      if (volume !== 100) payload.volume = volume;
      var file = customSoundFile();
      if (file) payload.customSound = file;
      return postHostJson(SOUND_PATH, payload, SOUND_WAIT_MS).then(function (body) {
        return !!(body && body.played);
      });
    }

    /** The settings page 试听 button: same chain as a real reminder, sound only. */
    function previewSound() {
      try {
        chime("done");
      } catch (error) {
        /* a broken preview never breaks the settings page */
      }
    }

    function chime(kind) {
      try {
        if (disposed || !settingsState.sound) return;
        var normalized = kind === "ask" || kind === "approval" ? "ask" : "done";
        if (canUseHostSound()) {
          playHostSound(normalized).then(function (played) {
            if (!played && !disposed && settingsState.sound) {
              playWebAudioChime(normalized);
            }
          });
          return;
        }
        playWebAudioChime(normalized);
      } catch (error) {
        /* a broken chime never breaks the notification */
      }
    }

    function tone(frequency, at, duration, volume) {
      var vol = typeof volume === "number" ? volume : 100;
      var peak = 0.055 * (vol / 100);
      if (peak <= 0) return;
      var oscillator = audioContext.createOscillator();
      var gain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(at);
      oscillator.stop(at + duration + 0.05);
    }

    /* ── host route bridge (window focus & native sound) ─────────────── */

    function postHostJson(path, body, timeoutMs) {
      try {
        if (typeof fetch !== "function") return Promise.resolve(null);
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        var timer = setTimeout(function () {
          try {
            if (controller) controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, timeoutMs);
        if (timer && typeof timer.unref === "function") timer.unref();
        var headers = { accept: "application/json" };
        var init = {
          method: "POST",
          headers: headers,
          cache: "no-store"
        };
        if (body !== undefined) {
          headers["content-type"] = "application/json";
          init.body = JSON.stringify(body);
        }
        if (controller) init.signal = controller.signal;
        return fetch(path, init)
          .then(function (response) {
            clearTimeout(timer);
            if (!response || !response.ok) return null;
            return response.json().then(
              function (parsed) {
                return parsed && typeof parsed === "object" ? parsed : null;
              },
              function () {
                return null;
              }
            );
          })
          .catch(function () {
            clearTimeout(timer);
            return null;
          });
      } catch (error) {
        return Promise.resolve(null);
      }
    }

    /**
     * Talk to /dsh-ding/settings without collapsing non-2xx answers: a 409
     * carries the fresher document and revision the caller must adopt.
     * Returns { status, body } or null when the host is unreachable.
     */
    function settingsRequest(method, body, timeoutMs, path) {
      try {
        if (typeof fetch !== "function") return Promise.resolve(null);
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        var timer = setTimeout(function () {
          try {
            if (controller) controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, timeoutMs);
        if (timer && typeof timer.unref === "function") timer.unref();
        var headers = { accept: "application/json" };
        var init = { method: method, headers: headers, cache: "no-store" };
        if (body !== undefined) {
          headers["content-type"] = "application/json";
          init.body = JSON.stringify(body);
        }
        if (controller) init.signal = controller.signal;
        return fetch(path || SETTINGS_PATH, init).then(function (response) {
          clearTimeout(timer);
          if (!response) return null;
          var status = typeof response.status === "number" ? response.status : response.ok ? 200 : 0;
          if (typeof response.json !== "function") return { status: status, body: null };
          return response.json().then(
            function (parsed) {
              return { status: status, body: parsed && typeof parsed === "object" ? parsed : null };
            },
            function () {
              return { status: status, body: null };
            }
          );
        }).catch(function () {
          clearTimeout(timer);
          return null;
        });
      } catch (error) {
        return Promise.resolve(null);
      }
    }

    /* ── settings import / export (#21) ─────────────────────────────── */

    function settingsImportFieldIssue(path, detail) {
      return {
        ok: false,
        code: "invalid",
        path: path,
        detail: detail,
        message: "第 1 项不合法：" + path + "：" + detail
      };
    }

    function settingsImportTemplates(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { issue: settingsImportFieldIssue("settings.templates", "必须是对象") };
      }
      for (var rawKey in value) {
        if (TEMPLATE_EVENT_KEYS.indexOf(rawKey) < 0) {
          return { issue: settingsImportFieldIssue("settings.templates." + rawKey, "未知字段") };
        }
      }
      var out = blankTemplateSettings();
      for (var i = 0; i < TEMPLATE_EVENT_KEYS.length; i++) {
        var event = TEMPLATE_EVENT_KEYS[i];
        var slot = value[event];
        if (slot === undefined) continue;
        if (!slot || typeof slot !== "object" || Array.isArray(slot)) {
          return { issue: settingsImportFieldIssue("settings.templates." + event, "必须是对象") };
        }
        for (var field in slot) {
          if (field !== "title" && field !== "body") {
            return { issue: settingsImportFieldIssue("settings.templates." + event + "." + field, "未知字段") };
          }
        }
        var title = slot.title === undefined ? "" : slot.title;
        var body = slot.body === undefined ? "" : slot.body;
        if (typeof title !== "string") return { issue: settingsImportFieldIssue("settings.templates." + event + ".title", "必须是字符串") };
        if (typeof body !== "string") return { issue: settingsImportFieldIssue("settings.templates." + event + ".body", "必须是字符串") };
        var unknownTitle = templateUnknownVariables(title);
        var unknownBody = templateUnknownVariables(body);
        if (unknownTitle.length > 0) return { issue: settingsImportFieldIssue("settings.templates." + event + ".title", "未知变量 {" + unknownTitle[0] + "}") };
        if (unknownBody.length > 0) return { issue: settingsImportFieldIssue("settings.templates." + event + ".body", "未知变量 {" + unknownBody[0] + "}") };
        if (Array.from(title).length > TEMPLATE_TITLE_LIMIT) return { issue: settingsImportFieldIssue("settings.templates." + event + ".title", "最多 " + TEMPLATE_TITLE_LIMIT + " 个码点") };
        if (Array.from(body).length > TEMPLATE_BODY_LIMIT) return { issue: settingsImportFieldIssue("settings.templates." + event + ".body", "最多 " + TEMPLATE_BODY_LIMIT + " 个码点") };
        out[event] = { title: title, body: body };
      }
      return { value: out };
    }

    function settingsBase64Bytes(value) {
      try {
        if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0) return null;
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
        var binary = atob(value);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        if (bytesToBase64(bytes) !== value) return null;
        return bytes;
      } catch (error) {
        return null;
      }
    }

    /** Strict whole-document validation for a settings import file. */
    function validateSettingsImportDocument(document) {
      if (!document || typeof document !== "object" || Array.isArray(document)) {
        return settingsImportFieldIssue("document", "必须是对象");
      }
      if (document.format !== SETTINGS_EXPORT_FORMAT) {
        return { ok: false, code: "format", message: "不是 dsh-ding 的设置文件" };
      }
      if (document.formatVersion === undefined) return settingsImportFieldIssue("formatVersion", "缺少版本号");
      if (typeof document.formatVersion !== "number" || !Number.isInteger(document.formatVersion)) {
        return settingsImportFieldIssue("formatVersion", "必须是整数");
      }
      if (document.formatVersion > SETTINGS_EXPORT_FORMAT_VERSION) {
        return { ok: false, code: "version-newer", message: "文件来自更新版本的 dsh-ding，请升级后再导入" };
      }
      if (document.formatVersion !== SETTINGS_EXPORT_FORMAT_VERSION) {
        return settingsImportFieldIssue("formatVersion", "只支持 1");
      }
      var envelopeKeys = ["format", "formatVersion", "exportedAt", "settings", "customSoundFile"];
      var documentKeys = Object.keys(document);
      for (var d = 0; d < documentKeys.length; d++) {
        if (envelopeKeys.indexOf(documentKeys[d]) < 0) return settingsImportFieldIssue("document." + documentKeys[d], "未知字段");
      }
      if (document.exportedAt !== undefined && typeof document.exportedAt !== "string") {
        return settingsImportFieldIssue("exportedAt", "必须是字符串");
      }
      if (!Object.prototype.hasOwnProperty.call(document, "settings")) return settingsImportFieldIssue("settings", "缺少 settings");
      var raw = document.settings;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return settingsImportFieldIssue("settings", "必须是对象");
      for (var rk in raw) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, rk)) return settingsImportFieldIssue("settings." + rk, "未知字段");
      }
      var out = defaultSettingsCopy();
      for (var key in DEFAULT_SETTINGS) {
        if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
        var value = raw[key];
        if (key === "templates") {
          var templatesResult = settingsImportTemplates(value);
          if (templatesResult.issue) return templatesResult.issue;
          out.templates = templatesResult.value;
          continue;
        }
        if (key === "customSound") {
          if (!isValidCustomSound(value)) return settingsImportFieldIssue("settings.customSound", "不合法");
          out.customSound = value === null ? null : { name: value.name, file: value.file };
          continue;
        }
        if (typeof value !== typeof DEFAULT_SETTINGS[key]) return settingsImportFieldIssue("settings." + key, "类型不合法");
        if (typeof value === "number") {
          if (!Number.isInteger(value) || value < 0) return settingsImportFieldIssue("settings." + key, "不合法");
          if (key === "soundVolume" && value > 100) return settingsImportFieldIssue("settings.soundVolume", "超出范围");
          if (key === "longtaskThresholdMs" && (value < 60000 || value > 7200000)) return settingsImportFieldIssue("settings.longtaskThresholdMs", "超出范围");
        }
        out[key] = value;
      }
      var hasCustomSoundFile = Object.prototype.hasOwnProperty.call(document, "customSoundFile");
      var customSoundFile = hasCustomSoundFile ? document.customSoundFile : undefined;
      if (out.customSound === null) {
        if (customSoundFile !== null && customSoundFile !== undefined) {
          return settingsImportFieldIssue("customSoundFile", "customSound 为 null 时必须为 null");
        }
        return { ok: true, settings: out };
      }
      if (!customSoundFile || typeof customSoundFile !== "object" || Array.isArray(customSoundFile)) {
        return settingsImportFieldIssue("customSoundFile", "customSound 非 null 时必须提供自定义铃声文件");
      }
      for (var ck in customSoundFile) {
        if (ck !== "name" && ck !== "dataBase64") return settingsImportFieldIssue("customSoundFile." + ck, "未知字段");
      }
      if (typeof customSoundFile.name !== "string" || customSoundFile.name.trim() === "") {
        return settingsImportFieldIssue("customSoundFile.name", "必须是非空字符串");
      }
      var bytes = settingsBase64Bytes(customSoundFile.dataBase64);
      if (!bytes) return settingsImportFieldIssue("customSoundFile.dataBase64", "不是有效的 base64");
      var checked = validateCustomSoundBytes(bytes);
      if (!checked.ok) return settingsImportFieldIssue("customSoundFile.dataBase64", "不是有效的 WAV（" + checked.reason + "）");
      out.customSound = { name: customSoundFile.name, file: out.customSound.file };
      return { ok: true, settings: out };
    }

    /** How many top-level settings items differ between two snapshots. */
    function settingsDiffSummary(current, incoming) {
      var total = 0;
      var changed = 0;
      for (var key in DEFAULT_SETTINGS) {
        total += 1;
        if (JSON.stringify(current ? current[key] : undefined) !== JSON.stringify(incoming ? incoming[key] : undefined)) changed += 1;
      }
      return { total: total, changed: changed };
    }

    /** dsh-ding-settings-YYYYMMDD-HHmm.json in local time. */
    function settingsExportFileName(at) {
      var date = at instanceof Date ? at : new Date(at === undefined ? Date.now() : at);
      var pad = function (value) { return value < 10 ? "0" + value : String(value); };
      return (
        "dsh-ding-settings-" +
        date.getFullYear() +
        pad(date.getMonth() + 1) +
        pad(date.getDate()) +
        "-" +
        pad(date.getHours()) +
        pad(date.getMinutes()) +
        ".json"
      );
    }

    function buildSettingsExportEnvelope(settings, customSoundFile, exportedAt) {
      return {
        format: SETTINGS_EXPORT_FORMAT,
        formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
        exportedAt: exportedAt || new Date().toISOString(),
        settings: settings,
        customSoundFile: customSoundFile === undefined ? null : customSoundFile
      };
    }

    /** A minimal valid 16-bit mono 44.1 kHz WAV: a stand-in for host-only custom sound bytes in the localStorage fallback. */
    function buildDegradedCustomSoundWav() {
      var sampleRate = 44100;
      var dataBytes = 2;
      var bytes = new Uint8Array(44 + dataBytes);
      var view = new DataView(bytes.buffer);
      var tag = function (offset, text) {
        for (var i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
      };
      tag(0, "RIFF");
      view.setUint32(4, 36 + dataBytes, true);
      tag(8, "WAVE");
      tag(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      tag(36, "data");
      view.setUint32(40, dataBytes, true);
      return bytes;
    }

    function buildLocalSettingsExportEnvelope() {
      var snapshot = JSON.parse(JSON.stringify(settingsState));
      var customSoundFile = null;
      if (snapshot.customSound && typeof snapshot.customSound === "object") {
        // The host copy does not exist in the localStorage fallback; the
        // in-memory customSound metadata (name + file) is all there is. A
        // valid placeholder WAV keeps the envelope acceptable to the same
        // strict import validator, so a degraded export still round-trips.
        customSoundFile = {
          name: snapshot.customSound.name,
          dataBase64: bytesToBase64(buildDegradedCustomSoundWav())
        };
      }
      return buildSettingsExportEnvelope(snapshot, customSoundFile, new Date().toISOString());
    }

    /** Pure client Blob URL + temporary <a download>; no showSaveFilePicker. */
    function downloadSettingsFile(envelope) {
      try {
        var text = JSON.stringify(envelope, null, 2);
        var blob = new Blob([text], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        var anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = settingsExportFileName(new Date());
        anchor.style = { display: "none" };
        if (document.body && typeof document.body.appendChild === "function") document.body.appendChild(anchor);
        anchor.click();
        if (document.body && typeof document.body.removeChild === "function") document.body.removeChild(anchor);
        URL.revokeObjectURL(url);
        return true;
      } catch (error) {
        return false;
      }
    }

    function applyLocalSettingsImport(nextSettings) {
      settingsState = nextSettings;
      saveSettings();
      emit(settingsListeners);
      checkLongtasks(Date.now());
    }

    /**
     * Ask the host for the full export envelope. Host unavailable falls back
     * to the in-memory settings snapshot (the same envelope shape).
     */
    function obtainSettingsExportDocument() {
      if (settingsStatusState.hostAvailable === false) {
        return Promise.resolve({ ok: true, document: buildLocalSettingsExportEnvelope() });
      }
      return settingsRequest("GET", undefined, SETTINGS_WAIT_MS, SETTINGS_EXPORT_PATH).then(function (result) {
        if (result && result.status === 200 && result.body && result.body.format === SETTINGS_EXPORT_FORMAT) {
          return { ok: true, document: result.body };
        }
        if (!result || result.status === 404 || result.status === 503) {
          setSettingsHostAvailable(false);
          return { ok: true, document: buildLocalSettingsExportEnvelope() };
        }
        return { ok: false };
      }).catch(function () {
        setSettingsHostAvailable(false);
        return { ok: true, document: buildLocalSettingsExportEnvelope() };
      });
    }

    /**
     * Ask the Host to restore and foreground the Desktop window.
     *
     * A renderer cannot do this itself: `window.focus()` only moves focus
     * inside the page, and the preload exposes no window-activation channel,
     * so a click on a Windows notification left the window minimized behind
     * every other app. The Host half owns the Win32 calls; this is the request.
     *
     * Resolves either way — a refused raise must never swallow the navigation
     * that follows it.
     *
     * @returns a promise that settles when the raise was attempted.
     */
    function raiseDesktopWindow() {
      return postHostJson(FOCUS_PATH, undefined, FOCUS_WAIT_MS).then(function (body) {
        return !!(body && body.ok);
      });
    }

    function syncHostDebug(enabled) {
      if (!canUseHostSound()) return Promise.resolve(false);
      return postHostJson(
        DEBUG_PATH,
        { action: "set", enabled: !!enabled, retentionDays: settingsState.retentionDays },
        DEBUG_WAIT_MS
      ).then(function (body) {
        return !!(body && body.ok);
      });
    }

    function debugLog(event, data) {
      if (!settingsState.debug || disposed) return;
      if (!canUseHostSound()) return;
      postHostJson(DEBUG_PATH, { action: "log", event: event, data: data || {} }, DEBUG_WAIT_MS);
    }

    function openDebugLogDir() {
      if (!canUseHostSound()) return Promise.resolve({ ok: false, opened: false, reason: "non-local-origin" });
      return postHostJson(DEBUG_PATH, { action: "open-dir" }, DEBUG_WAIT_MS).then(function (body) {
        return body || { ok: false, opened: false, reason: "request-failed" };
      });
    }

    /* session navigation, optional and guarded */

    function openSession(sessionId) {
      if (disposed) return;
      try {
        var uiWorkspace = optionalService("uiWorkspace");
        if (uiWorkspace && typeof uiWorkspace.openSession === "function") {
          uiWorkspace.openSession(sessionId);
        }
      } catch (error) {
        /* navigation is a courtesy; the toast still dismissed */
      }
    }

    /* ── styles ───────────────────────────────────────────────────────── */

    /* NOTE: the entry's ROOT element is the stack itself, positioned in the
     * bottom-right corner. It deliberately is NOT a full-viewport wrapper:
     * the overlay layer makes every direct child clickable
     * (.overlayLayer > * { pointer-events: auto }), so a full-inset wrapper
     * would swallow clicks meant for the app underneath. */
    var CSS = [
      ".ding-stack{position:absolute;right:14px;bottom:14px;display:flex;flex-direction:column;",
      "align-items:flex-end;gap:10px;max-width:min(380px,calc(100vw - 28px));}",
      /* Theme-following card — deliberately NOT the shell's system-toast fill.
       * --dsw-alias-toast-bg is neutral-bluish-800 in the LIGHT theme (a
       * near-black toast), so --dsw-alias-label-* text on it is unreadable;
       * the card therefore borrows the raised surface + elevation the shell's
       * own dialogs and menus use, which flips with the light/dark theme. */
      ".ding-toast{display:flex;align-items:flex-start;gap:10px;box-sizing:border-box;",
      "width:min(360px,calc(100vw - 28px));padding:10px 12px;border-radius:var(--dsw-radius-lg);",
      "background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);",
      "border:1px solid transparent;box-shadow:var(--dsw-elevation-panel,var(--dsw-shadow-lv3));",
      "cursor:pointer;font:inherit;text-align:start;",
      "animation:ding-in .24s cubic-bezier(.21,1.02,.55,1);",
      "transition:opacity .2s ease,transform .2s ease,border-color .15s ease,box-shadow .15s ease;}",
      "@media(hover:hover){.ding-toast:hover{border-color:var(--dsw-alias-border-l3);",
      "box-shadow:var(--dsw-elevation-prominent,var(--dsw-shadow-lv3));}}",
      /* "waiting for your answer" wears the same amber hairline as the shell's
       * approval card, so the state reads at a glance in either theme. */
      ".ding-toast[data-kind=ask]{border-color:var(--dsw-alias-state-warn-secondary);}",
      ".ding-toast[data-kind=approval]{border-color:var(--dsw-alias-state-warn-secondary);}",
      ".ding-dot{flex:none;width:8px;height:8px;margin-top:6px;border-radius:999px;",
      "background:var(--dsw-alias-state-success-primary);}",
      ".ding-toast[data-kind=ask] .ding-dot{background:var(--dsw-alias-state-warn-primary);}",
      ".ding-toast[data-kind=approval] .ding-dot{background:var(--dsw-alias-state-warn-primary);}",
      ".ding-body{flex:1;min-width:0;}",
      ".ding-line1{display:flex;align-items:baseline;justify-content:space-between;gap:8px;}",
      ".ding-badge{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);}",
      ".ding-time{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-title{margin-top:2px;font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary);",
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".ding-msg{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}",
      ".ding-close{flex:none;border:none;background:transparent;color:var(--dsw-alias-label-tertiary);",
      "font:inherit;font-size:14px;line-height:1;padding:2px 5px;border-radius:var(--dsw-radius-sm);cursor:pointer;}",
      "@media(hover:hover){.ding-close:hover{background:var(--dsw-alias-interactive-bg-hover);",
      "color:var(--dsw-alias-label-secondary);}}",
      ".ding-leaving{opacity:0;transform:translateY(8px);}",
      "@keyframes ding-in{from{opacity:0;transform:translateX(24px);}to{opacity:1;transform:none;}}",
      "@media(prefers-reduced-motion:reduce){.ding-toast,.ding-switch,.ding-switch-thumb{animation:none;transition:none;}}",
      /* settings page — mirrors the shell's native General Settings rhythm:
       * explicit px typography (note: --dsw-font-xs-13 is a font shorthand,
       * not a font-size token), left label+hint column, right control column,
       * separated by 0.5px border-l2 hairlines. */
      ".ding-settings{display:flex;flex-direction:column;width:100%;max-width:680px;font:inherit;",
      "color:var(--dsw-alias-label-primary);}",
      ".ding-settings-head{display:flex;flex-direction:column;gap:6px;padding:2px 0 16px;",
      "border-bottom:0.5px solid var(--dsw-alias-border-l2);}",
      ".ding-settings-title{margin:0;font-size:16px;font-weight:600;line-height:24px;",
      "color:var(--dsw-alias-label-primary);}",
      ".ding-settings-intro{margin:0;font-size:13px;font-weight:400;line-height:20px;",
      "color:var(--dsw-alias-label-secondary);}",
      ".ding-rows{display:flex;flex-direction:column;}",
      ".ding-row{display:flex;align-items:center;justify-content:space-between;gap:24px;",
      "padding:14px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2);}",
      ".ding-row:last-child{border-bottom:none;}",
      ".ding-row--wrap{flex-wrap:wrap;row-gap:10px;}",
      ".ding-row-text{flex:1 1 200px;min-width:0;display:flex;flex-direction:column;gap:4px;}",
      ".ding-row-label{display:block;font-size:14px;font-weight:500;line-height:20px;",
      "color:var(--dsw-alias-label-primary);}",
      "label.ding-row-label{cursor:pointer;}",
      ".ding-row-hint{display:block;font-size:12px;font-weight:400;line-height:18px;",
      "color:var(--dsw-alias-label-tertiary);}",
      ".ding-row-control{flex:none;display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;}",
      /* Native-matched switch (36x20 pill, 16x16 thumb, brand-primary track). */
      ".ding-switch{box-sizing:border-box;position:relative;flex:none;display:inline-flex;align-items:center;",
      "width:36px;height:20px;padding:2px;border:0;border-radius:999px;",
      "background:var(--dsw-alias-border-l3);cursor:pointer;transition:background-color .15s ease;}",
      ".ding-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary);}",
      ".ding-switch:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);",
      "outline-offset:2px;}",
      ".ding-switch-thumb{display:block;width:16px;height:16px;border-radius:999px;",
      "background:var(--dsw-alias-switch-thumb,#fff);box-shadow:0 1px 2px rgba(0,0,0,.16);",
      "transition:transform .15s ease;}",
      ".ding-switch[aria-checked=true] .ding-switch-thumb{transform:translateX(16px);}",
      /* Styled selector pill matching DesktopChannelRow. */
      ".ding-select-wrap{position:relative;display:inline-flex;align-items:center;}",
      ".ding-select{appearance:none;-webkit-appearance:none;height:32px;padding:0 30px 0 12px;",
      "border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);",
      "background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));",
      "color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;",
      "transition:background-color .12s ease,border-color .12s ease;}",
      "@media(hover:hover){.ding-select:hover{background:var(--dsw-alias-interactive-bg-hover);}}",
      ".ding-select:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);",
      "outline-offset:1px;}",
      ".ding-select option{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}",
      ".ding-longtask-threshold{box-sizing:border-box;width:64px;height:32px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;}",
      ".ding-select-chevron{position:absolute;right:9px;width:14px;height:14px;pointer-events:none;",
      "color:var(--dsw-alias-label-secondary);}",
      /* Permission status pill with semantic dot. */
      ".ding-status{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;",
      "border-radius:999px;background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-1));",
      "font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-secondary);}",
      ".ding-status-dot{width:6px;height:6px;border-radius:999px;flex:none;",
      "background:var(--dsw-alias-state-idle-primary);}",
      ".ding-status[data-tone=granted] .ding-status-dot{background:var(--dsw-alias-state-success-primary);}",
      ".ding-status[data-tone=default] .ding-status-dot{background:var(--dsw-alias-state-warn-primary);}",
      ".ding-status[data-tone=denied] .ding-status-dot{background:var(--dsw-alias-state-error-primary);}",
      /* Action buttons. */
      ".ding-button{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;",
      "border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);",
      "color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-md);",
      "font:inherit;font-size:13px;font-weight:400;line-height:20px;white-space:nowrap;cursor:pointer;",
      "transition:background-color .12s ease,border-color .12s ease;}",
      "@media(hover:hover){.ding-button:hover{background:var(--dsw-alias-interactive-bg-hover);",
      "border-color:var(--dsw-alias-border-l3);}}",
      ".ding-button:active{transform:translateY(0.5px);}",
      ".ding-button:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);",
      "outline-offset:1px;}",
      /* Variant B《分类侧栏》: a left category rail and one right-hand panel. */
      ".ding-settings--variant-b{display:grid;grid-template-columns:minmax(180px,220px) minmax(0,1fr);gap:24px;max-width:860px;align-items:start;}",
      ".ding-settings-nav{display:flex;flex-direction:column;gap:10px;}",
      ".ding-settings-search{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;}",
      ".ding-settings-categories{display:flex;flex-direction:column;gap:2px;}",
      ".ding-settings-category{display:flex;align-items:center;height:32px;padding:0 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;text-align:start;cursor:pointer;}",
      "@media(hover:hover){.ding-settings-category:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}}",
      ".ding-settings-category[aria-current=page]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600;}",
      ".ding-settings-footer{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-settings-panel{min-width:0;display:flex;flex-direction:column;gap:12px;}",
      ".ding-settings-panel-title{margin:0;font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);}",
      ".ding-overview-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}",
      ".ding-stat{display:flex;flex-direction:column;gap:4px;padding:12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);}",
      ".ding-stat-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-stat-value{font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary);}",
      ".ding-overview-links{display:flex;flex-wrap:wrap;gap:8px;}",
      ".ding-overview-link{display:inline-flex;align-items:center;height:32px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;}",
      ".ding-settings-status-note{padding:8px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-1));font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}",
      ".ding-settings-placeholder{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-template-tabs{display:flex;flex-wrap:wrap;gap:4px;}",
      ".ding-template-tab{display:inline-flex;align-items:center;height:30px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer;}",
      ".ding-template-tab[aria-selected=true]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:600;}",
      ".ding-template-field{display:flex;flex-direction:column;gap:4px;padding:8px 0;}",
      ".ding-template-input,.ding-template-textarea{box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;}",
      ".ding-template-textarea{min-height:64px;resize:vertical;}",
      ".ding-template-count{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-template-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);}",
      ".ding-template-variables{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-template-card{padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);}",
      ".ding-sound-volume{width:180px;}",
      ".ding-sound-volume-value{min-width:28px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);}",
      ".ding-sound-name{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-sound-platform{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}",
      ".ding-settings-io-block{display:flex;flex-direction:column;gap:8px;}",
      ".ding-settings-io-title{margin:0;font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);}",
      ".ding-settings-io-desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);}",
      ".ding-settings-io-actions{display:flex;align-items:center;gap:8px;}",
      ".ding-settings-io-confirm{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);}",
      ".ding-settings-io-confirm-actions{display:flex;gap:8px;}",
      ".ding-settings-io-success{font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary);}",
      ".ding-settings-io-entry{grid-column:1/-1;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:16px;}",
      "@media(max-width:640px){.ding-settings--variant-b{grid-template-columns:1fr;}}"
    ].join("\n");

    function installStyles() {
      try {
        if (typeof document === "undefined" || !document.head) return;
        /* Rewrite rather than bail out when the element is already there: a
         * bundle re-evaluated without a full page load keeps the previous
         * <style> node, and stale rules are worse than none. */
        var element = document.getElementById(STYLE_ID);
        if (element === null) {
          element = document.createElement("style");
          element.id = STYLE_ID;
          document.head.appendChild(element);
        }
        if (element.textContent !== CSS) element.textContent = CSS;
      } catch (error) {
        /* a missing stylesheet only costs polish */
      }
    }

    /* ── components ───────────────────────────────────────────────────── */

    function formatTime(at) {
      try {
        var date = new Date(at);
        var hours = String(date.getHours());
        var minutes = String(date.getMinutes());
        return (hours.length < 2 ? "0" + hours : hours) + ":" + (minutes.length < 2 ? "0" + minutes : minutes);
      } catch (error) {
        return "";
      }
    }

    function ToastCard(props) {
      var toast = props.toast;
      var c = props.copy;
      var badge = notificationBadge(toast.kind, c);
      var message = typeof toast.body === "string" ? toast.body : defaultToastMessage(toast.kind, c, toast.detail);
      return React.createElement(
        "div",
        {
          className: "ding-toast" + (toast.leaving ? " ding-leaving" : ""),
          "data-kind": toast.kind,
          role: toast.kind === "ask" || toast.kind === "approval" ? "alert" : "status",
          title: c.goTitle,
          onClick: function (event) {
            if (event && typeof event.stopPropagation === "function") event.stopPropagation();
            props.open();
          }
        },
        React.createElement("span", { className: "ding-dot", "aria-hidden": "true" }),
        React.createElement(
          "div",
          { className: "ding-body" },
          React.createElement(
            "div",
            { className: "ding-line1" },
            React.createElement("span", { className: "ding-badge" }, badge),
            React.createElement("span", { className: "ding-time" }, formatTime(toast.at))
          ),
          React.createElement("div", { className: "ding-title" }, toast.title),
          React.createElement("div", { className: "ding-msg" }, message)
        ),
        React.createElement(
          "button",
          {
            className: "ding-close",
            type: "button",
            title: c.close,
            "aria-label": c.close,
            onClick: function (event) {
              if (event && typeof event.stopPropagation === "function") event.stopPropagation();
              props.dismiss();
            }
          },
          "×"
        )
      );
    }

    /** The overlay entry: the bottom-right stack, or nothing at all. */
    function ToastStack(props) {
      var current = props.useToasts(function (snapshot) {
        return snapshot;
      });
      if (!current || current.length === 0) return null;
      var c = copy();
      return React.createElement(
        "div",
        { className: "ding-stack", role: "region", "aria-label": c.pluginName, "data-dsh-ding": "stack" },
        current.map(function (toast) {
          return React.createElement(ToastCard, {
            key: toast.key,
            toast: toast,
            copy: c,
            open: function () {
              props.openSession(toast.sessionId);
            },
            dismiss: function () {
              props.dismiss(toast.key);
            }
          });
        })
      );
    }

    function ToggleRow(props) {
      var controlId = "ding-toggle-" + props.id;
      return React.createElement(
        "div",
        { className: "ding-row" },
        React.createElement(
          "div",
          { className: "ding-row-text" },
          React.createElement("label", { className: "ding-row-label", htmlFor: controlId }, props.label),
          React.createElement("span", { className: "ding-row-hint" }, props.hint)
        ),
        React.createElement(
          "button",
          {
            id: controlId,
            type: "button",
            role: "switch",
            "aria-checked": props.checked ? "true" : "false",
            "aria-label": props.label,
            className: "ding-switch",
            onClick: function () {
              props.onChange(!props.checked);
            }
          },
          React.createElement("span", { className: "ding-switch-thumb", "aria-hidden": "true" })
        )
      );
    }

    function SelectChevron() {
      return React.createElement(
        "svg",
        {
          className: "ding-select-chevron",
          viewBox: "0 0 16 16",
          fill: "none",
          "aria-hidden": "true"
        },
        React.createElement("path", {
          d: "M4.5 6.25L8 9.75L11.5 6.25",
          stroke: "currentColor",
          strokeWidth: "1.4",
          strokeLinecap: "round",
          strokeLinejoin: "round"
        })
      );
    }

    /**
     * The settings-nav glyph for this page: a bell, not the shell's default
     * gear. A settings section that registers no icon in
     * `settings.section.icon` keeps the shell fallback (a gear), which makes
     * the reminder page indistinguishable from a generic settings page.
     *
     * @param props - owner props supplied by the settings nav row: `size`
     *   (requested square edge in pixels) and `active` (selected state).
     */
    function SettingsBellIcon(props) {
      var size = props && props.size ? props.size : 16;
      return React.createElement(
        "svg",
        {
          viewBox: "0 0 16 16",
          width: size,
          height: size,
          fill: "none",
          "aria-hidden": "true"
        },
        React.createElement("path", {
          d: "M8 2.25C5.93 2.25 4.25 3.93 4.25 6V9.25L3.1 11.1C2.93 11.38 3.13 11.75 3.46 11.75H12.54C12.87 11.75 13.07 11.38 12.9 11.1L11.75 9.25V6C11.75 3.93 10.07 2.25 8 2.25Z",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          strokeLinejoin: "round"
        }),
        React.createElement("path", {
          d: "M6.65 13.25C6.92 13.85 7.42 14.15 8 14.15C8.58 14.15 9.08 13.85 9.35 13.25",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          strokeLinejoin: "round"
        })
      );
    }

    function durationLabel(c, ms) {
      if (ms === 4000) return c.dur4;
      if (ms === 15000) return c.dur15;
      if (ms === 30000) return c.dur30;
      if (ms === 0) return c.dur0;
      return c.dur8;
    }

    function retentionLabel(c, days) {
      if (days === 3) return c.retention3;
      if (days === 14) return c.retention14;
      if (days === 30) return c.retention30;
      if (days === 0) return c.retentionForever;
      return c.retention7;
    }

    function longtaskThresholdMinutes(ms) {
      var minutes = Math.round(Number(ms) / 60000);
      if (!isFinite(minutes)) return 10;
      return Math.max(1, Math.min(120, minutes));
    }

    function SettingsOverview(props) {
      var c = props.c;
      var current = props.current || {};
      var enabledEvents = 0;
      var hasEventSwitches = false;
      var eventTotal = 0;
      var eventKeys = ["approval", "plan-review", "question", "longtask"];
      for (var i = 0; i < eventKeys.length; i++) {
        if (typeof current[eventKeys[i]] === "boolean") {
          hasEventSwitches = true;
          eventTotal += 1;
        }
        if (current[eventKeys[i]] === true) enabledEvents += 1;
      }
      var volume = typeof current.soundVolume === "number" ? String(current.soundVolume) : "—";
      var customSound = current.customSound && current.customSound.name ? current.customSound.name : c.settingsSoundDefault;
      var templateDefaultCount = 0;
      if (current.templates && typeof current.templates === "object") {
        for (var ti = 0; ti < TEMPLATE_EVENT_KEYS.length; ti++) {
          var tslot = current.templates[TEMPLATE_EVENT_KEYS[ti]] || {};
          var ttitle = typeof tslot.title === "string" ? tslot.title : "";
          var tbody = typeof tslot.body === "string" ? tslot.body : "";
          if (ttitle.trim() === "" && tbody.trim() === "") templateDefaultCount += 1;
        }
      }
      var templatesValue = templateDefaultCount + " / " + TEMPLATE_EVENT_KEYS.length;
      var stats = [
        { key: "events", label: c.settingsOverviewEvents, value: hasEventSwitches ? enabledEvents + " / " + eventTotal : "—" },
        { key: "volume", label: c.settingsOverviewVolume, value: volume },
        { key: "sound", label: c.settingsOverviewSound, value: current.customSound ? customSound : c.settingsSoundDefault },
        { key: "templates", label: c.settingsOverviewTemplates, value: templatesValue }
      ];
      var links = SETTINGS_CATEGORIES.filter(function (item) { return item.id !== "overview"; }).map(function (item) {
        return React.createElement(
          "button",
          {
            key: item.id,
            type: "button",
            className: "ding-overview-link",
            "data-category": item.id,
            onClick: function () { props.goCategory(item.id); }
          },
          c[item.label]
        );
      });
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "overview" },
        React.createElement("p", { className: "ding-settings-intro" }, c.settingsIntro),
        React.createElement(
          "div",
          { className: "ding-overview-stats" },
          stats.map(function (stat) {
            return React.createElement(
              "div",
              { key: stat.key, className: "ding-stat" },
              React.createElement("span", { className: "ding-stat-label" }, stat.label),
              React.createElement("span", { className: "ding-stat-value" }, stat.value)
            );
          })
        ),
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.settingsOverviewByCategory),
        React.createElement("div", { className: "ding-overview-links" }, links),
        props.status && props.status.hostAvailable === false
          ? React.createElement("div", { className: "ding-settings-status-note", role: "status" }, c.settingsStorageLocal)
          : null
      );
    }

    function SettingsEventsPanel(props) {
      var c = props.c;
      var current = props.current;
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "events" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categoryEvents),
        React.createElement("p", { className: "ding-settings-intro" }, c.settingsEventsIntro),
        React.createElement(
          "div",
          { className: "ding-rows" },
          React.createElement(ToggleRow, {
            id: "approval",
            checked: current.approval,
            label: c.eventApprovalLabel,
            hint: c.eventApprovalHint,
            onChange: function (checked) { props.setSetting("approval", checked); }
          }),
          React.createElement(ToggleRow, {
            id: "plan-review",
            checked: current["plan-review"],
            label: c.eventPlanReviewLabel,
            hint: c.eventPlanReviewHint,
            onChange: function (checked) { props.setSetting("plan-review", checked); }
          }),
          React.createElement(ToggleRow, {
            id: "question",
            checked: current.question,
            label: c.eventQuestionLabel,
            hint: c.eventQuestionHint,
            onChange: function (checked) { props.setSetting("question", checked); }
          }),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap", "data-row": "longtask" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("label", { className: "ding-row-label", htmlFor: "ding-toggle-longtask" }, c.eventNameLongtask),
              React.createElement("span", { className: "ding-row-hint" }, c.eventLongtaskHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "button",
                {
                  id: "ding-toggle-longtask",
                  type: "button",
                  role: "switch",
                  "aria-checked": current.longtask ? "true" : "false",
                  "aria-label": c.eventNameLongtask,
                  className: "ding-switch",
                  onClick: function () { props.setSetting("longtask", !current.longtask); }
                },
                React.createElement("span", { className: "ding-switch-thumb", "aria-hidden": "true" })
              ),
              React.createElement("label", { className: "ding-row-label", htmlFor: "ding-longtask-threshold" }, c.longtaskThresholdLabel),
              React.createElement("input", {
                id: "ding-longtask-threshold",
                className: "ding-longtask-threshold",
                type: "number",
                min: 1,
                max: 120,
                step: 1,
                value: String(longtaskThresholdMinutes(current.longtaskThresholdMs)),
                "aria-label": c.longtaskThresholdAria,
                onChange: function (event) {
                  var minutes = Number(event.target.value);
                  if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 120) {
                    props.setSetting("longtaskThresholdMs", minutes * 60000);
                  }
                }
              }),
              React.createElement("span", { className: "ding-row-hint" }, c.longtaskThresholdUnit + c.longtaskThresholdRange)
            )
          )
        )
      );
    }

    function SettingsTemplatesPanel(props) {
      var c = props.c;
      var current = props.current || {};
      var templates = current.templates && typeof current.templates === "object" ? current.templates : {};
      var tabPair = React.useState(props.initialTemplateTab || "done");
      var requested = tabPair[0];
      var active = TEMPLATE_EVENT_KEYS.indexOf(requested) >= 0 ? requested : "done";
      var setActive = tabPair[1];
      var slot = templates[active] && typeof templates[active] === "object" ? templates[active] : {};
      var titleValue = typeof slot.title === "string" ? slot.title : "";
      var bodyValue = typeof slot.body === "string" ? slot.body : "";
      var titleIssues = templateFieldIssues(titleValue, TEMPLATE_TITLE_LIMIT);
      var bodyIssues = templateFieldIssues(bodyValue, TEMPLATE_BODY_LIMIT);
      var errorPair = React.useState("");
      var errorText = errorPair[0];
      var setErrorText = errorPair[1];
      var editField = function (field, value) {
        var limit = field === "title" ? TEMPLATE_TITLE_LIMIT : TEMPLATE_BODY_LIMIT;
        var issues = templateFieldIssues(value, limit);
        if (issues.length > 0) {
          setErrorText(issues.join("；"));
          return;
        }
        setErrorText("");
        var next = cloneTemplateSettings(templates);
        next[active][field] = value;
        props.setSetting("templates", next);
      };
      var resetActive = function () {
        var next = cloneTemplateSettings(templates);
        next[active] = { title: "", body: "" };
        props.setSetting("templates", next);
      };
      var issueNodes = function (issues) {
        return issues.map(function (message) {
          return React.createElement("span", { key: message, className: "ding-template-error", role: "alert" }, message);
        });
      };
      var tabs = TEMPLATE_EVENT_KEYS.map(function (event) {
        return React.createElement(
          "button",
          {
            key: event,
            type: "button",
            role: "tab",
            "aria-selected": active === event ? "true" : "false",
            "data-template-tab": event,
            className: "ding-template-tab" + (active === event ? " is-active" : ""),
            onClick: function () { setActive(event); }
          },
          eventDisplayName(event, c)
        );
      });
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "templates" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categoryTemplates),
        React.createElement("p", { className: "ding-settings-intro" }, c.settingsTemplatesIntro),
        React.createElement("div", { className: "ding-template-tabs", role: "tablist" }, tabs),
        React.createElement(
          "div",
          { className: "ding-template-field", "data-template-panel": active },
          React.createElement("label", { className: "ding-row-label", htmlFor: "ding-template-title" }, c.templateTitleLabel),
          React.createElement("input", {
            id: "ding-template-title",
            className: "ding-template-input",
            type: "text",
            value: titleValue,
            placeholder: c.templatePlaceholder,
            "data-template-field": "title",
            onChange: function (event) { editField("title", event.target.value); }
          }),
          React.createElement("span", { className: "ding-template-count" }, String(Array.from(titleValue).length) + " / " + TEMPLATE_TITLE_LIMIT),
          issueNodes(titleIssues),
          errorText ? React.createElement("span", { className: "ding-template-error", role: "alert" }, errorText) : null
        ),
        React.createElement(
          "div",
          { className: "ding-template-field", "data-template-panel": active },
          React.createElement("label", { className: "ding-row-label", htmlFor: "ding-template-body" }, c.templateBodyLabel),
          React.createElement("textarea", {
            id: "ding-template-body",
            className: "ding-template-textarea",
            value: bodyValue,
            placeholder: c.templatePlaceholder,
            rows: 3,
            "data-template-field": "body",
            onChange: function (event) { editField("body", event.target.value); }
          }),
          React.createElement("span", { className: "ding-template-count" }, String(Array.from(bodyValue).length) + " / " + TEMPLATE_BODY_LIMIT),
          issueNodes(bodyIssues)
        ),
        React.createElement("p", { className: "ding-template-variables" }, c.templateVariables),
        React.createElement(
          "div",
          { className: "ding-template-card" },
          React.createElement("button", { className: "ding-button", type: "button", onClick: resetActive }, c.templateReset)
        )
      );
    }

    function SettingsSoundPanel(props) {
      var c = props.c;
      var current = props.current || {};
      var volume = isValidSoundVolume(current.soundVolume) ? current.soundVolume : 100;
      var custom = isValidCustomSound(current.customSound) ? current.customSound : null;
      var noticePair = React.useState("");
      var notice = noticePair[0];
      var setNotice = noticePair[1];
      var fileInputRef = React.useRef(null);

      var acceptFile = function (file) {
        try {
          if (!file) return;
          var issue = soundFileIssue(file, c);
          if (issue) {
            setNotice(issue);
            return;
          }
          var name = file.name;
          var read = typeof file.arrayBuffer === "function" ? file.arrayBuffer() : null;
          if (!read || typeof read.then !== "function") {
            setNotice(c.soundErrorRead);
            return;
          }
          read.then(function (buffer) {
            var checked = validateCustomSoundBytes(buffer);
            if (!checked.ok) {
              setNotice(soundReasonText(checked.reason, c));
              return null;
            }
            var bytes = new Uint8Array(buffer);
            return fetch(SOUND_CUSTOM_PATH, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ name: name, dataBase64: bytesToBase64(bytes) })
            }).then(function (response) {
              return response && typeof response.json === "function" ? response.json() : null;
            }).then(function (body) {
              if (body && body.ok === true && body.customSound) {
                setNotice("");
                props.setSetting("customSound", body.customSound);
              } else {
                setNotice(c.soundErrorUpload);
              }
            });
          }).catch(function () {
            setNotice(c.soundErrorRead);
          });
        } catch (error) {
          setNotice(c.soundErrorRead);
        }
      };
      var onFileChange = function (event) {
        var file = event && event.target && event.target.files ? event.target.files[0] : null;
        if (file) acceptFile(file);
      };
      var openPicker = function () {
        if (fileInputRef.current && typeof fileInputRef.current.click === "function") fileInputRef.current.click();
      };

      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "sound" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categorySound),
        React.createElement("p", { className: "ding-settings-intro" }, c.settingsSoundIntro),
        React.createElement(
          "div",
          { className: "ding-rows" },
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap", "data-row": "sound-volume" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("label", { className: "ding-row-label", htmlFor: "ding-sound-volume" }, c.soundVolumeLabel),
              React.createElement("span", { className: "ding-row-hint" }, c.soundVolumeHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement("input", {
                id: "ding-sound-volume",
                className: "ding-sound-volume",
                type: "range",
                min: "0",
                max: "100",
                step: "1",
                value: String(volume),
                "aria-label": c.soundVolumeLabel,
                "data-sound-volume": "true",
                onChange: function (event) {
                  var next = Number(event && event.target ? event.target.value : NaN);
                  if (isValidSoundVolume(next)) props.setSetting("soundVolume", next);
                }
              }),
              React.createElement("b", { className: "ding-sound-volume-value", "data-sound-volume-value": "true" }, String(volume)),
              React.createElement(
                "button",
                {
                  className: "ding-button",
                  type: "button",
                  "data-sound-preview": "true",
                  onClick: function () {
                    if (typeof props.previewSound === "function") props.previewSound();
                  }
                },
                c.soundPreview
              )
            )
          ),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap", "data-row": "custom-sound" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("span", { className: "ding-row-label" }, c.customSoundLabel),
              React.createElement("span", { className: "ding-row-hint" }, c.customSoundHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "button",
                { className: "ding-button", type: "button", "data-sound-choose": "true", onClick: openPicker },
                c.customSoundChoose
              ),
              React.createElement("input", {
                id: "ding-sound-file",
                className: "ding-sound-file-input",
                type: "file",
                accept: ".wav,audio/wav",
                "data-sound-file": "true",
                style: { display: "none" },
                ref: fileInputRef,
                onChange: onFileChange
              }),
              React.createElement(
                "span",
                { className: "ding-sound-name", "data-sound-name": "true" },
                custom ? custom.name : c.settingsSoundNone
              ),
              React.createElement(
                "button",
                {
                  className: "ding-button",
                  type: "button",
                  "data-sound-restore": "true",
                  onClick: function () { props.setSetting("customSound", null); }
                },
                c.customSoundRestore
              )
            )
          )
        ),
        notice ? React.createElement("span", { className: "ding-template-error", role: "alert" }, notice) : null,
        React.createElement("p", { className: "ding-sound-platform" }, c.settingsSoundPlatform)
      );
    }

    function SettingsGeneralPanel(props) {
      var c = props.c;
      var current = props.current;
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "general" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categoryGeneral),
        React.createElement(
          "div",
          { className: "ding-rows" },
          React.createElement(ToggleRow, {
            id: "toast",
            checked: current.toast,
            label: c.toastToggle,
            hint: c.toastHint,
            onChange: function (checked) { props.setSetting("toast", checked); }
          }),
          React.createElement(ToggleRow, {
            id: "native",
            checked: current.native,
            label: c.nativeToggle,
            hint: c.nativeHint,
            onChange: function (checked) { props.setSetting("native", checked); }
          }),
          React.createElement(ToggleRow, {
            id: "sound",
            checked: current.sound,
            label: c.soundToggle,
            hint: c.soundHint,
            onChange: function (checked) { props.setSetting("sound", checked); }
          }),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("label", { className: "ding-row-label", htmlFor: "ding-duration" }, c.durationLabel),
              React.createElement("span", { className: "ding-row-hint" }, c.durationHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "span",
                { className: "ding-select-wrap" },
                React.createElement(
                  "select",
                  {
                    id: "ding-duration",
                    className: "ding-select",
                    value: String(current.durationMs),
                    onChange: function (event) { props.setSetting("durationMs", Number(event.target.value)); }
                  },
                  DURATION_CHOICES.map(function (ms) {
                    return React.createElement("option", { key: String(ms), value: String(ms) }, durationLabel(c, ms));
                  })
                ),
                React.createElement(SelectChevron, null)
              )
            )
          ),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("span", { className: "ding-row-label" }, c.permTitle),
              React.createElement("span", { className: "ding-row-hint" }, c.permHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "span",
                { className: "ding-status", "data-tone": props.permTone },
                React.createElement("span", { className: "ding-status-dot", "aria-hidden": "true" }),
                props.permStatusText
              ),
              props.permValue === "default"
                ? React.createElement(
                    "button",
                    {
                      className: "ding-button",
                      type: "button",
                      onClick: function () {
                        requestNativePermission();
                        props.refreshPerm();
                      }
                    },
                    c.nativeEnable
                  )
                : null
            )
          ),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("span", { className: "ding-row-label" }, c.previewTitle),
              React.createElement("span", { className: "ding-row-hint" }, c.previewHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "button",
                {
                  className: "ding-button",
                  type: "button",
                  onClick: function () { announce("done", previewSessionId(), true); }
                },
                c.preview
              ),
              React.createElement(
                "button",
                {
                  className: "ding-button",
                  type: "button",
                  onClick: function () { props.previewNative(); }
                },
                c.nativePreview
              )
            )
          )
        )
      );
    }

    function SettingsDiagnosticsPanel(props) {
      var c = props.c;
      var current = props.current;
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "diagnostics" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categoryDiagnostics),
        React.createElement(
          "div",
          { className: "ding-rows" },
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("span", { className: "ding-row-label" }, c.debugToggle),
              React.createElement("span", { className: "ding-row-hint" }, c.debugHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "button",
                {
                  className: "ding-button",
                  type: "button",
                  onClick: function () {
                    if (typeof props.openLogDir === "function") props.openLogDir();
                  }
                },
                c.debugOpenDir
              ),
              React.createElement(
                "button",
                {
                  type: "button",
                  role: "switch",
                  "aria-checked": current.debug ? "true" : "false",
                  "aria-label": c.debugToggle,
                  className: "ding-switch",
                  onClick: function () { props.setSetting("debug", !current.debug); }
                },
                React.createElement("span", { className: "ding-switch-thumb", "aria-hidden": "true" })
              )
            )
          ),
          React.createElement(
            "div",
            { className: "ding-row ding-row--wrap" },
            React.createElement(
              "div",
              { className: "ding-row-text" },
              React.createElement("label", { className: "ding-row-label", htmlFor: "ding-retention" }, c.retentionLabel),
              React.createElement("span", { className: "ding-row-hint" }, c.retentionHint)
            ),
            React.createElement(
              "div",
              { className: "ding-row-control" },
              React.createElement(
                "span",
                { className: "ding-select-wrap" },
                React.createElement(
                  "select",
                  {
                    id: "ding-retention",
                    className: "ding-select",
                    value: String(current.retentionDays),
                    onChange: function (event) { props.setSetting("retentionDays", Number(event.target.value)); }
                  },
                  RETENTION_CHOICES.map(function (days) {
                    return React.createElement("option", { key: String(days), value: String(days) }, retentionLabel(c, days));
                  })
                ),
                React.createElement(SelectChevron, null)
              )
            )
          )
        )
      );
    }

    function SettingsIOBlock(props) {
      var c = props.c;
      var errorPair = React.useState("");
      var errorText = errorPair[0];
      var setErrorText = errorPair[1];
      var noticePair = React.useState("");
      var noticeText = noticePair[0];
      var setNoticeText = noticePair[1];
      var pendingPair = React.useState(null);
      var pending = pendingPair[0];
      var setPending = pendingPair[1];
      var fileInputRef = React.useRef(null);

      var openPicker = function () {
        if (fileInputRef.current && typeof fileInputRef.current.click === "function") fileInputRef.current.click();
      };

      var onExport = function () {
        setErrorText("");
        setNoticeText("");
        var show = function (document) {
          if (document && downloadSettingsFile(document)) setNoticeText(c.settingsIoExported);
          else setErrorText(c.settingsIoErrorRead);
        };
        obtainSettingsExportDocument().then(function (result) {
          if (result && result.ok) show(result.document);
          else setErrorText(c.settingsIoErrorRead);
        }).catch(function () {
          setErrorText(c.settingsIoErrorRead);
        });
      };

      var onFileChange = function (event) {
        var file = event && event.target && event.target.files ? event.target.files[0] : null;
        if (!file) return;
        setErrorText("");
        setNoticeText("");
        setPending(null);
        if (typeof file.size === "number" && file.size > SETTINGS_IMPORT_MAX_BYTES) {
          setErrorText(c.settingsIoErrorTooLarge);
          return;
        }
        try {
          var read = typeof file.text === "function" ? file.text() : null;
          if (!read || typeof read.then !== "function") {
            setErrorText(c.settingsIoErrorRead);
            return;
          }
          read.then(function (text) {
            var parsed;
            try {
              parsed = JSON.parse(String(text));
            } catch (error) {
              setErrorText(c.settingsIoErrorJson);
              return;
            }
            var validation = validateSettingsImportDocument(parsed);
            if (!validation.ok) {
              setErrorText(validation.message || c.settingsIoErrorFormat);
              return;
            }
            var summary = settingsDiffSummary(settingsState, validation.settings);
            setPending({ document: parsed, settings: validation.settings, total: summary.total, changed: summary.changed });
          }).catch(function () {
            setErrorText(c.settingsIoErrorRead);
          });
        } catch (error) {
          setErrorText(c.settingsIoErrorRead);
        }
      };

      var cancelPending = function () {
        setPending(null);
        setErrorText("");
      };

      var confirmPending = function () {
        if (!pending) return;
        var documentToImport = pending.document;
        var nextSettings = pending.settings;
        var finishLocal = function () {
          applyLocalSettingsImport(nextSettings);
          setPending(null);
          setErrorText("");
          setNoticeText(c.settingsIoSuccess);
        };
        setErrorText("");
        setNoticeText("");
        if (settingsStatusState.hostAvailable === false) {
          finishLocal();
          return;
        }
        settingsRequest("POST", { document: documentToImport, baseRevision: settingsRevision }, SETTINGS_WAIT_MS, SETTINGS_IMPORT_PATH).then(function (result) {
          if (result && result.status === 200 && result.body && result.body.ok === true && result.body.settings) {
            adoptHostPayload(result.body);
            setPending(null);
            setNoticeText(c.settingsIoSuccess);
            return;
          }
          if (result && result.status === 409 && result.body && result.body.settings) {
            adoptHostPayload(result.body);
            setPending(null);
            setErrorText(c.settingsIoErrorStale);
            return;
          }
          if (result && result.status === 400) {
            setPending(null);
            setErrorText((result.body && result.body.reason) || c.settingsIoErrorField);
            return;
          }
          if (result && result.status === 413) {
            setPending(null);
            setErrorText(c.settingsIoErrorTooLarge);
            return;
          }
          if (!result || result.status === 503 || result.status === 404) {
            setSettingsHostAvailable(false);
            finishLocal();
            return;
          }
          setPending(null);
          setErrorText(c.settingsIoErrorRead);
        }).catch(function () {
          setSettingsHostAvailable(false);
          finishLocal();
        });
      };

      var confirmText = "";
      if (pending) {
        confirmText = String(c.settingsIoConfirm).split("{total}").join(String(pending.total)).split("{diff}").join(String(pending.changed));
      }

      return React.createElement(
        "div",
        { className: "ding-settings-io-block", "data-io-block": "true" },
        React.createElement("h4", { className: "ding-settings-io-title" }, c.settingsIoTitle),
        React.createElement("p", { className: "ding-settings-io-desc" }, c.settingsIoIntro),
        React.createElement(
          "div",
          { className: "ding-settings-io-actions" },
          React.createElement(
            "button",
            { className: "ding-button", type: "button", "data-io-export": "true", onClick: onExport },
            c.settingsIoExport
          ),
          React.createElement(
            "button",
            { className: "ding-button", type: "button", "data-io-import": "true", onClick: openPicker },
            c.settingsIoImport
          ),
          React.createElement("input", {
            className: "ding-settings-io-file",
            type: "file",
            accept: ".json,application/json",
            "data-io-file": "true",
            style: { display: "none" },
            ref: fileInputRef,
            onChange: onFileChange
          })
        ),
        errorText ? React.createElement("span", { className: "ding-template-error", role: "alert", "data-io-error": "true" }, errorText) : null,
        noticeText ? React.createElement("span", { className: "ding-settings-io-success", "data-io-success": "true" }, noticeText) : null,
        pending
          ? React.createElement(
              "div",
              { className: "ding-settings-io-confirm", role: "dialog", "data-io-confirm": "true" },
              React.createElement("p", { className: "ding-settings-io-desc" }, confirmText),
              React.createElement(
                "div",
                { className: "ding-settings-io-confirm-actions" },
                React.createElement(
                  "button",
                  { className: "ding-button", type: "button", "data-io-confirm-yes": "true", onClick: confirmPending },
                  c.settingsIoConfirmButton
                ),
                React.createElement(
                  "button",
                  { className: "ding-button", type: "button", "data-io-confirm-no": "true", onClick: cancelPending },
                  c.settingsIoCancelled
                )
              )
            )
          : null
      );
    }

    function SettingsIOPanel(props) {
      var c = props.c;
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": "io" },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c.categoryImportExport),
        React.createElement(SettingsIOBlock, { c: c })
      );
    }

    function SettingsPlaceholderPanel(props) {
      var c = props.c;
      var category = props.category;
      return React.createElement(
        "div",
        { className: "ding-settings-panel", "data-panel": category.id },
        React.createElement("h4", { className: "ding-settings-panel-title" }, c[category.label]),
        React.createElement("p", { className: "ding-settings-placeholder" }, c.settingsComingSoon)
      );
    }

    function SettingsSection(props) {
      var current = props.useSettings(function (snapshot) { return snapshot; });
      var status = typeof props.useSettingsStatus === "function"
        ? props.useSettingsStatus(function (snapshot) { return snapshot; })
        : { hostAvailable: null };
      var c = copy();
      var activePair = React.useState(props.initialCategory || "overview");
      var active = activePair[0];
      var setActive = activePair[1];
      var permPair = React.useState(permissionState());
      var permValue = permPair[0];
      var setPerm = permPair[1];
      var refreshPerm = function () {
        setTimeout(function () { setPerm(permissionState()); }, 80);
        setTimeout(function () { setPerm(permissionState()); }, 700);
      };
      var permTone =
        permValue === "granted" ? "granted" : permValue === "denied" ? "denied" : permValue === "unsupported" ? "unsupported" : "default";
      var permStatusText =
        permValue === "granted"
          ? c.permStatusGranted
          : permValue === "denied"
            ? c.permStatusDenied
            : permValue === "unsupported"
              ? c.permStatusUnsupported
              : c.permStatusDefault;
      var goCategory = function (id) {
        try {
          setActive(id);
        } catch (error) {
          /* a read-only renderer can still display the current panel */
        }
      };
      var categories = SETTINGS_CATEGORIES.map(function (item) {
        return React.createElement(
          "button",
          {
            key: item.id,
            type: "button",
            className: "ding-settings-category",
            "data-category": item.id,
            "aria-current": active === item.id ? "page" : undefined,
            onClick: function () { goCategory(item.id); }
          },
          c[item.label]
        );
      });
      var activeCategory = SETTINGS_CATEGORIES.filter(function (item) { return item.id === active; })[0] || SETTINGS_CATEGORIES[0];
      var panel;
      if (active === "overview") {
        panel = React.createElement(SettingsOverview, { c: c, current: current, status: status, goCategory: goCategory });
      } else if (active === "events") {
        panel = React.createElement(SettingsEventsPanel, { c: c, current: current, setSetting: props.setSetting });
      } else if (active === "sound") {
        panel = React.createElement(SettingsSoundPanel, {
          c: c,
          current: current,
          setSetting: props.setSetting,
          previewSound: props.previewSound
        });
      } else if (active === "templates") {
        panel = React.createElement(SettingsTemplatesPanel, {
          c: c,
          current: current,
          setSetting: props.setSetting,
          initialTemplateTab: props.initialTemplateTab
        });
      } else if (active === "general") {
        panel = React.createElement(SettingsGeneralPanel, {
          c: c,
          current: current,
          permValue: permValue,
          permTone: permTone,
          permStatusText: permStatusText,
          refreshPerm: refreshPerm,
          previewNative: props.previewNative,
          setSetting: props.setSetting
        });
      } else if (active === "io") {
        panel = React.createElement(SettingsIOPanel, { c: c });
      } else if (active === "diagnostics") {
        panel = React.createElement(SettingsDiagnosticsPanel, { c: c, current: current, setSetting: props.setSetting, openLogDir: props.openLogDir });
      } else {
        panel = React.createElement(SettingsPlaceholderPanel, { c: c, category: activeCategory });
      }
      var footer = c.settingsStorageHost + " · dsh_ding_settings";
      if (status && status.hostAvailable === true) {
        footer += " / " + c.settingsStorageRevision + " " + settingsRevision + " · " + c.settingsStorageSaved;
      }
      var bottomIo = active === "io"
        ? null
        : React.createElement(
            "div",
            { className: "ding-settings-io-entry", "data-io-entry": "true" },
            React.createElement(SettingsIOBlock, { c: c })
          );
      return React.createElement(
        "div",
        { className: "ding-settings ding-settings--variant-b" },
        React.createElement(
          "aside",
          { className: "ding-settings-nav" },
          React.createElement("input", {
            className: "ding-settings-search",
            type: "search",
            placeholder: c.settingsSearch,
            "aria-label": c.settingsSearch,
            readOnly: true
          }),
          React.createElement("h3", { className: "ding-settings-title" }, c.pluginName),
          React.createElement("nav", { className: "ding-settings-categories", "aria-label": c.settingsNav }, categories),
          React.createElement("div", { className: "ding-settings-footer" }, footer)
        ),
        panel,
        bottomIo
      );
    }

    /* ── inject faces ─────────────────────────────────────────────────── */

    /* Built once and reused: the renderer caches bound props by the FACE's
     * object identity, so a fresh object per render would rebuild every hook
     * wrapper and resubscribe on each render. */
    var overlayFace = null;
    var settingsFace = null;

    function buildFaces() {
      overlayFace = {
        hooks: { toasts: toastsObservable },
        openSession: function (sessionId) {
          openSession(sessionId);
        },
        dismiss: function (key) {
          dismissToast(key);
        }
      };
      settingsFace = {
        hooks: { settings: settingsObservable, settingsStatus: settingsStatusObservable },
        setSetting: function (name, value) {
          setSetting(name, value);
        },
        reloadSettings: function () {
          return loadSettingsFromHost();
        },
        requestNative: function () {
          return requestNativePermission();
        },
        previewNative: function () {
          // Preview the OS toast itself (alongside the chime when enabled),
          // independent of the in-app toast switch so settings can prove the native path.
          var sessionId = previewSessionId();
          var previewCopy = copy();
          var rendered = renderNotification("done", sessionId, undefined, previewCopy);
          if (nativeNotify("done", rendered.title, sessionId, previewCopy, undefined, rendered.body)) {
            chime("done");
          }
        },
        previewSound: function () {
          previewSound();
        },
        openLogDir: function () {
          return openDebugLogDir();
        }
      };
    }

    /* ── slot registration ───────────────────────────────────────────── */

    function registerOverlay(ctx) {
      try {
        ctx.slots.inject(OVERLAY_SLOT, function () {
          return ctx.slots.register(
            {
              name: OVERLAY_SLOT,
              id: OVERLAY_ENTRY_ID,
              order: OVERLAY_ENTRY_ORDER,
              inject: function () {
                return overlayFace;
              }
            },
            ToastStack
          );
        });
      } catch (error) {
        try {
          console.error("[" + PACKAGE_ID + "] overlay registration failed:", error);
        } catch (ignored) {
          /* nothing to do */
        }
      }
    }

    function registerSettings(ctx) {
      try {
        ctx.slots.inject(SETTINGS_SLOT, function () {
          return ctx.slots.register(
            {
              name: SETTINGS_SLOT,
              id: SETTINGS_ENTRY_ID,
              order: SETTINGS_ENTRY_ORDER,
              label: function () {
                return copy().settingsNav;
              },
              inject: function () {
                return settingsFace;
              }
            },
            SettingsSection
          );
        });
      } catch (error) {
        try {
          console.error("[" + PACKAGE_ID + "] settings registration failed:", error);
        } catch (ignored) {
          /* nothing to do */
        }
      }
    }

    /**
     * Give this settings section its own nav glyph. The shell pairs an icon
     * registration with the section by id and falls back to a gear when none
     * matches; without this entry the reminder page wears the generic gear.
     *
     * @param ctx - client cordis context.
     */
    function registerSettingsIcon(ctx) {
      try {
        ctx.slots.inject("settings.section.icon", function () {
          return ctx.slots.register(
            {
              name: "settings.section.icon",
              id: SETTINGS_ENTRY_ID,
              order: SETTINGS_ENTRY_ORDER
            },
            SettingsBellIcon
          );
        });
      } catch (error) {
        try {
          console.error("[" + PACKAGE_ID + "] settings icon registration failed:", error);
        } catch (ignored) {
          /* nothing to do */
        }
      }
    }

    /* ── plugin entry ─────────────────────────────────────────────────── */

    /** Required client service: the slot registry. Everything else is read
     * optionally (or through ctx.inject), so this plugin never leaves its
     * fiber pending on a service a shell does not ship. */
    var inject = ["slots"];

    /**
     * @param ctx - client cordis context.
     */
    function apply(ctx) {
      ctxRef = ctx;
      disposed = false;
      hostLocale = readLocaleService(ctx);
      buildFaces();
      installStyles();
      armPermissionRequest();
      var disarmHostToast = armHostToastActivation();
      var disarmAudioUnlock = armAudioUnlock();
      var disarmSettingsSync = armSettingsSync();
      loadSettingsFromHost();
      if (settingsState.debug) syncHostDebug(true);

      /* The status source drives every reminder. Resolved through
       * ctx.inject so the settings page still mounts on a shell without it.
       * DSH 0.4 uses the associated service key "uiSession:sessionStatus";
       * DSH 0.3 only provides the legacy dotted "uiSession.sessionStatus".
       * Cordis 0.4 still silently normalizes a dotted key to the colon key,
       * so try both and let the first one to resolve own the watcher. */
      var statusWatchStarted = false;
      var startStatusWatch = function (inner) {
        if (statusWatchStarted) return;
        statusWatchStarted = true;
        inner.effect(
          function () {
            var status = inner.uiSession && inner.uiSession.sessionStatus;
            if (!status || typeof status.subscribe !== "function") {
              try {
                console.warn("[" + PACKAGE_ID + "] uiSession.sessionStatus is unavailable; toasts disabled");
              } catch (ignored) {
                /* nothing to do */
              }
              return function () {};
            }
            /* a fresh fiber baselines afresh: no toasts fire on (re)load */
            prevStatus = null;
            longtaskStates = new Map();
            var onChange = function () {
              try {
                reconcile(status.getSnapshot());
              } catch (error) {
                try {
                  console.error("[" + PACKAGE_ID + "] status reconcile failed:", error);
                } catch (ignored) {
                  /* nothing to do */
                }
              }
            };
            var off = status.subscribe(onChange);
            onChange();
            return function () {
              off();
              statusWatchStarted = false;
            };
          },
          "dsh-ding: session status watch"
        );
      };
      try {
        ctx.inject(["uiSession", "uiSession:sessionStatus"], startStatusWatch);
      } catch (error) {
        try {
          console.error("[" + PACKAGE_ID + "] cannot watch session status:", error);
        } catch (ignored) {
          /* nothing to do */
        }
      }
      try {
        ctx.inject(["uiSession", "uiSession.sessionStatus"], startStatusWatch);
      } catch (error) {
        try {
          console.error("[" + PACKAGE_ID + "] cannot watch session status:", error);
        } catch (ignored) {
          /* nothing to do */
        }
      }

      registerOverlay(ctx);
      registerSettings(ctx);
      registerSettingsIcon(ctx);

      ctx.effect(
        function () {
          return function () {
            disposed = true;
            clearActiveNotifications();
            if (typeof disarmHostToast === "function") disarmHostToast();
            if (typeof disarmAudioUnlock === "function") disarmAudioUnlock();
            if (typeof disarmSettingsSync === "function") disarmSettingsSync();
          };
        },
        "dsh-ding: lifetime"
      );

      /* a tiny, documented preview hook: the settings page uses it too */
      try {
        window[PACKAGE_ID] = {
          version: VERSION,
          preview: function (kind) {
            announce(kind === "ask" ? "question" : kind === "approval" ? "approval" : "done", previewSessionId(), true);
          }
        };
      } catch (error) {
        /* the hook is a convenience only */
      }

      try {
        console.info(
          "[" + PACKAGE_ID + "] client half active — bottom-right toasts on task finish / awaiting answer"
        );
      } catch (ignored) {
        /* nothing to do */
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.__internals = {
      VERSION: VERSION,
      OVERLAY_SLOT: OVERLAY_SLOT,
      SETTINGS_SLOT: SETTINGS_SLOT,
      CSS: CSS,
      copy: copy,
      currentLocaleId: currentLocaleId,
      approvalMessage: approvalMessage,
      longtaskMessage: longtaskMessage,
      longtaskThresholdMinutes: longtaskThresholdMinutes,
      eventDisplayName: eventDisplayName,
      TEMPLATE_EVENT_KEYS: TEMPLATE_EVENT_KEYS,
      TEMPLATE_VARIABLE_NAMES: TEMPLATE_VARIABLE_NAMES,
      TEMPLATE_TITLE_LIMIT: TEMPLATE_TITLE_LIMIT,
      TEMPLATE_BODY_LIMIT: TEMPLATE_BODY_LIMIT,
      CUSTOM_SOUND_MAX_BYTES: CUSTOM_SOUND_MAX_BYTES,
      CUSTOM_SOUND_MAX_SECONDS: CUSTOM_SOUND_MAX_SECONDS,
      isValidSoundVolume: isValidSoundVolume,
      isValidCustomSound: isValidCustomSound,
      normalizeRemoteSettings: normalizeRemoteSettings,
      validateCustomSoundBytes: validateCustomSoundBytes,
      readWavFormatBytes: readWavFormatBytes,
      soundReasonText: soundReasonText,
      soundFileIssue: soundFileIssue,
      SettingsSoundPanel: SettingsSoundPanel,
      templateUnknownVariables: templateUnknownVariables,
      templateFieldIssues: templateFieldIssues,
      normalizeTemplateSettings: normalizeTemplateSettings,
      templateVariableValues: templateVariableValues,
      renderNotification: renderNotification,
      applyTemplateText: applyTemplateText,
      toastLingerMs: toastLingerMs,
      EVENT_SWITCH_KEYS: EVENT_SWITCH_KEYS,
      ToastStack: ToastStack,
      SettingsSection: SettingsSection,
      SettingsIOPanel: SettingsIOPanel,
      SettingsIOBlock: SettingsIOBlock,
      validateSettingsImportDocument: validateSettingsImportDocument,
      settingsDiffSummary: settingsDiffSummary,
      settingsExportFileName: settingsExportFileName,
      buildSettingsExportEnvelope: buildSettingsExportEnvelope,
      downloadSettingsFile: downloadSettingsFile,
      obtainSettingsExportDocument: obtainSettingsExportDocument,
      settings: settingsObservable,
      toasts: toastsObservable,
      notificationTag: notificationTag,
      notificationInstanceTag: notificationInstanceTag,
      activeNotifications: activeNotifications,
      FOCUS_PATH: FOCUS_PATH,
      SOUND_PATH: SOUND_PATH,
      SOUND_CUSTOM_PATH: SOUND_CUSTOM_PATH,
      DEBUG_PATH: DEBUG_PATH,
      SETTINGS_PATH: SETTINGS_PATH,
      SETTINGS_EXPORT_PATH: SETTINGS_EXPORT_PATH,
      SETTINGS_IMPORT_PATH: SETTINGS_IMPORT_PATH,
      SETTINGS_EXPORT_FORMAT: SETTINGS_EXPORT_FORMAT,
      SETTINGS_EXPORT_FORMAT_VERSION: SETTINGS_EXPORT_FORMAT_VERSION,
      SETTINGS_IMPORT_MAX_BYTES: SETTINGS_IMPORT_MAX_BYTES,
      SETTINGS_MIGRATED_KEY: SETTINGS_MIGRATED_KEY,
      SETTINGS_CATEGORIES: SETTINGS_CATEGORIES,
      settingsStatus: settingsStatusObservable,
      loadSettingsFromHost: loadSettingsFromHost,
      getSettingsRevision: function () { return settingsRevision; },
      raiseDesktopWindow: raiseDesktopWindow,
      openDebugLogDir: openDebugLogDir,
      chime: chime,
      canUseHostSound: canUseHostSound,
      NOTIFY_PATH: NOTIFY_PATH,
      DISMISS_PATH: DISMISS_PATH,
      nativeLifetimeMs: nativeLifetimeMs,
      liveHostToasts: liveHostToasts
    };
    return module.exports;
  }
});
