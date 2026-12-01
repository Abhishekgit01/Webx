/* Webx On-Screen Overlay (Step 1C):
 * - Closed Shadow DOM host in the top layer (Popover API) with fixed fallback
 * - Never modifies or tags the host page DOM
 * - Anchors Surface A (per-card badges + highlight boxes) & Surface B (docked tray + #N of M pill)
 * - Full cleanup on Esc, hotkey (Alt+Shift+W), payment/login focus, or removal/navigation
 */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxOverlay) return;

  const STYLES = `
    :host { all: initial; pointer-events: none; }
    .webx-root {
      font-family: "Webx Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #111113;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
    }
    @media (prefers-color-scheme: dark) {
      .webx-root { color: #f4f4f6; }
    }
    .sr-only {
      position: absolute; width: 1px; height: 1px; overflow: hidden;
      clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
    }
    .hl-box {
      position: fixed;
      border: 2.5px solid #f59e0b;
      border-radius: 6px;
      background: rgba(245, 158, 11, 0.08);
      pointer-events: none;
      transition: transform 120ms ease;
    }
    .focus-scrim {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      z-index: 0;
    }
    .evidence-box {
      position: fixed;
      border: 2.5px solid #38bdf8;
      border-radius: 10px;
      background: rgba(56, 189, 248, 0.12);
      box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.18);
      pointer-events: none;
      z-index: 2;
    }
    .filled-box {
      position: fixed;
      border: 2px solid #0D9462;
      border-radius: 10px;
      background: rgba(13, 148, 98, 0.08);
      pointer-events: none;
      z-index: 2;
    }
    .healed-target-lock {
      position: fixed;
      border: 2.5px solid #0D9462;
      border-radius: 12px;
      box-shadow: 0 0 0 4px rgba(13, 148, 98, 0.20), inset 0 0 0 1px rgba(255, 255, 255, 0.65);
      background: rgba(13, 148, 98, 0.10);
      pointer-events: none;
      z-index: 3;
      animation: targetLock 420ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    .webx-scan-bar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 3px;
      background: linear-gradient(90deg, transparent 0%, #0D9462 45%, #34D399 55%, transparent 100%);
      background-size: 200% 100%;
      pointer-events: none;
      z-index: 9;
      animation: scanSweepTop 1.25s linear infinite;
    }
    @keyframes targetLock {
      0% { transform: scale(1.08); opacity: 0.4; }
      65% { transform: scale(0.99); opacity: 1; }
      100% { transform: scale(1); opacity: 1; }
    }
    @keyframes scanSweepTop {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .healed-target-lock, .webx-scan-bar,
      .circle-scrim, .circle-hint-pill, .circle-crop-frame,
      .circle-bracket, .circle-scan-sweep, .circle-answer-box,
      .circle-skeleton-line, .circle-eq-bar {
        animation: none !important;
        transition: none !important;
      }
    }
    /* --- Freehand Circle-to-Search --- */
    .circle-scrim {
      position: fixed; inset: 0;
      background: rgba(15, 23, 42, 0.22);
      backdrop-filter: blur(2px);
      -webkit-backdrop-filter: blur(2px);
      pointer-events: auto;
      z-index: 20;
      animation: circleScrimIn 200ms ease-out forwards;
    }
    .circle-hint-pill {
      position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
      padding: 10px 18px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.90);
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
      border: 1px solid #DBE4DF; color: #0F172A;
      font-size: 13px; font-weight: 600;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
      pointer-events: none; z-index: 22;
      animation: circleHintSlide 250ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    .circle-canvas {
      position: fixed; inset: 0; width: 100vw; height: 100vh;
      cursor: crosshair; pointer-events: auto; touch-action: none;
      z-index: 21;
    }
    .circle-spotlight-dim {
      position: fixed;
      background: rgba(15, 23, 42, 0.36);
      pointer-events: auto;
      z-index: 20;
    }
    .circle-crop-frame {
      position: fixed;
      border-radius: 10px;
      border: 2px solid transparent;
      pointer-events: none;
      overflow: hidden;
      z-index: 21;
      transition: border-color 220ms ease;
    }
    .circle-crop-frame.is-locked {
      border-color: #0D9462;
      box-shadow: 0 0 0 1px rgba(13, 148, 98, 0.28), 0 8px 28px rgba(13, 148, 98, 0.18);
    }
    .circle-bracket {
      position: absolute; width: 14px; height: 14px;
      border-color: #0D9462; border-style: solid; border-width: 0;
      animation: circleBracketSnap 400ms cubic-bezier(0.3, 1.5, 0.5, 1) forwards;
    }
    .circle-bracket-tl { top: 0; left: 0; border-top-width: 3px; border-left-width: 3px; border-top-left-radius: 6px; }
    .circle-bracket-tr { top: 0; right: 0; border-top-width: 3px; border-right-width: 3px; border-top-right-radius: 6px; }
    .circle-bracket-bl { bottom: 0; left: 0; border-bottom-width: 3px; border-left-width: 3px; border-bottom-left-radius: 6px; }
    .circle-bracket-br { bottom: 0; right: 0; border-bottom-width: 3px; border-right-width: 3px; border-bottom-right-radius: 6px; }
    .circle-scan-sweep {
      position: absolute; inset: 0;
      background: linear-gradient(180deg, transparent 0%, rgba(13, 148, 98, 0.28) 50%, rgba(52, 211, 153, 0.55) 54%, transparent 60%);
      background-size: 100% 220%;
      animation: circleScanSweep 1.2s linear infinite;
      pointer-events: none;
    }
    .circle-answer-box {
      position: fixed;
      width: min(400px, calc(100vw - 24px));
      padding: 12px;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid #DBE4DF;
      box-shadow: 0 18px 44px rgba(15, 23, 42, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.9);
      color: #0F172A;
      pointer-events: auto;
      z-index: 23;
      display: flex; flex-direction: column; gap: 10px;
      animation: circleBoxPop 320ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    .circle-bar {
      display: flex; align-items: center; gap: 8px;
    }
    .circle-thumb {
      width: 36px; height: 36px; min-width: 36px;
      border-radius: 8px; object-fit: cover;
      border: 1px solid #DBE4DF; background: #E2F4EB;
    }
    .circle-input {
      flex: 1 1 auto; min-width: 0; min-height: 44px;
      padding: 0 14px; border-radius: 999px;
      border: 1px solid #DBE4DF; background: #FFFFFF; color: #0F172A;
      font-size: 13px; font-family: inherit;
    }
    .circle-input:focus { outline: 2px solid #0D9462; outline-offset: 1px; }
    .circle-send-btn {
      width: 44px; height: 44px; min-width: 44px; min-height: 44px;
      border-radius: 999px; border: 0;
      background: #0F172A; color: #FFFFFF;
      font-size: 14px; font-weight: 700; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .circle-close-btn {
      width: 44px; height: 44px; min-width: 44px; min-height: 44px;
      border-radius: 999px; border: 1px solid #DBE4DF;
      background: #FFFFFF; color: #0F172A;
      font-size: 16px; font-weight: 600; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .circle-body { display: flex; flex-direction: column; gap: 6px; }
    .circle-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .circle-kind-pill {
      display: inline-flex; align-items: center; padding: 2px 9px;
      border-radius: 999px; font-size: 11px; font-weight: 700;
      background: #E2F4EB; color: #09744D;
    }
    .circle-title { font-size: 14px; font-weight: 700; color: #0F172A; margin: 0; }
    .circle-summary {
      margin: 0; font-size: 14px; line-height: 1.42; color: #0F172A;
      font-family: Georgia, "Iowan Old Style", "Times New Roman", serif;
    }
    .circle-skeleton-line {
      height: 14px; border-radius: 999px;
      background: linear-gradient(90deg, #E2F4EB 0%, #BCE8D4 50%, #E2F4EB 100%);
      background-size: 200% 100%;
      animation: circleSkeleton 1.1s linear infinite;
    }
    .circle-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .circle-action-btn {
      min-height: 44px; padding: 0 12px; border-radius: 999px;
      border: 1px solid #DBE4DF; background: #FFFFFF; color: #0F172A;
      font-size: 12px; font-weight: 600; cursor: pointer;
      display: inline-flex; align-items: center; gap: 6px;
    }
    .circle-action-btn-primary {
      background: #09744D; border-color: #09744D; color: #FFFFFF;
    }
    .circle-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; }
    .circle-eq-bar {
      width: 3px; height: 6px; border-radius: 2px; background: #0D9462;
      animation: circleEqPulse 600ms ease-in-out infinite alternate;
    }
    .circle-eq-bar:nth-child(2) { animation-delay: 150ms; }
    .circle-eq-bar:nth-child(3) { animation-delay: 300ms; }
    @keyframes circleScrimIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes circleHintSlide { from { opacity: 0; transform: translate(-50%, -14px); } to { opacity: 1; transform: translate(-50%, 0); } }
    @keyframes circleBracketSnap {
      0% { transform: scale(1.25); opacity: 0.3; }
      70% { transform: scale(0.96); opacity: 1; }
      100% { transform: scale(1); opacity: 1; }
    }
    @keyframes circleScanSweep { 0% { background-position: 0 -120%; } 100% { background-position: 0 220%; } }
    @keyframes circleBoxPop { from { opacity: 0; transform: translateY(14px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
    @keyframes circleSkeleton { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
    @keyframes circleEqPulse { from { height: 4px; } to { height: 12px; } }
    @keyframes circleSpin { to { transform: rotate(360deg); } }
    .circle-loading-row {
      display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
    }
    .circle-spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid rgba(13, 148, 98, 0.25);
      border-top-color: #0D9462;
      animation: circleSpin 0.8s linear infinite;
      flex-shrink: 0;
    }
    @media (prefers-color-scheme: dark) {
      .circle-hint-pill, .circle-answer-box {
        background: rgba(11, 17, 23, 0.92); color: #F1F5F9; border-color: rgba(255, 255, 255, 0.14);
      }
      .circle-title, .circle-summary { color: #F1F5F9; }
      .circle-input, .circle-close-btn, .circle-action-btn {
        background: #161F2C; color: #F1F5F9; border-color: rgba(255, 255, 255, 0.16);
      }
      .circle-send-btn { background: #0D9462; color: #FFFFFF; }
    }
    .trap-box {
      position: fixed;
      border: 2px dashed #f59e0b;
      border-radius: 6px;
      background: rgba(245, 158, 11, 0.09);
      pointer-events: none;
      z-index: 2;
    }
    .trap-box-danger {
      border-color: #ef4444;
      background: rgba(239, 68, 68, 0.10);
    }
    .card-badge-wrap {
      position: fixed;
      display: inline-flex;
      gap: 6px;
      align-items: center;
      pointer-events: auto;
      z-index: 2;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 44px;
      padding: 0 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid rgba(15, 23, 42, 0.12);
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: #0F172A;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.92);
      cursor: pointer;
    }
    .pill-dismiss {
      position: fixed;
      top: 14px;
      right: 14px;
      width: 32px;
      min-width: 32px;
      height: 32px;
      min-height: 32px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      line-height: 1;
      font-weight: 700;
      z-index: 10;
      cursor: pointer;
    }
    .pill-best { background: #09744D; color: #ffffff; border-color: #09744D; }
    .pill-low { background: #0F172A; color: #ffffff; border-color: #0F172A; }
    .evidence-pill { background: #0D9462; color: #ffffff; border-color: #0D9462; }
    .pill-warn { background: #B45309; color: #ffffff; border-color: #B45309; }
    .pill-danger { background: #DC2626; color: #ffffff; border-color: #DC2626; }
    .pill-rank {
      position: fixed;
      top: 14px;
      right: 14px;
      pointer-events: auto;
    }
    .why-pop {
      position: fixed;
      max-width: 280px;
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 12px;
      line-height: 1.4;
      background: rgba(255, 255, 255, 0.96);
      color: #0F172A;
      border: 1px solid #DBE4DF;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
      pointer-events: auto;
      z-index: 4;
    }
    .explain-card {
      position: fixed;
      max-width: min(340px, calc(100vw - 16px));
      padding: 12px 14px;
      border-radius: 16px;
      font-size: 12px;
      line-height: 1.4;
      background: rgba(255, 255, 255, 0.90);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      color: #0F172A;
      border: 1.5px solid #DBE4DF;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.9);
      pointer-events: auto;
      z-index: 6;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .explain-card-caution { border-color: #B45309; }
    .explain-card-danger { border-color: #DC2626; }
    .explain-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .explain-badge {
      display: inline-flex; align-items: center; padding: 2px 8px;
      border-radius: 999px; font-size: 11px; font-weight: 700;
      background: #E2F4EB; color: #09744D;
    }
    .explain-badge-caution { background: #B45309; color: #ffffff; }
    .explain-badge-danger { background: #DC2626; color: #ffffff; }
    .explain-line { margin: 0; font-size: 12px; line-height: 1.35; word-break: break-word; }
    .explain-line1 { font-weight: 600; }
    .explain-line2 { color: #566574; }
    .explain-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .explain-btn {
      min-height: 32px; padding: 0 10px; border-radius: 999px;
      border: 1px solid #DBE4DF; background: #FFFFFF;
      color: #0F172A; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .tray {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: min(460px, calc(100vw - 28px));
      max-height: min(62vh, 460px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid #DBE4DF;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.16);
      pointer-events: auto;
      overflow: hidden;
    }
    @media (prefers-color-scheme: dark) {
      .pill { background: rgba(15, 23, 42, 0.88); color: #F1F5F9; border-color: rgba(255, 255, 255, 0.12); }
      .tray, .why-pop, .explain-card { background: rgba(11, 17, 23, 0.92); color: #F1F5F9; border-color: rgba(255, 255, 255, 0.12); }
      .explain-line2 { color: #94A3B8; }
      .explain-btn { background: #161F2C; border-color: rgba(255, 255, 255, 0.14); color: #F1F5F9; }
      .explain-card-caution { border-color: #f59e0b; }
      .explain-card-danger { border-color: #ef4444; }
      .explain-badge { background: rgba(244, 244, 246, 0.12); }
      .explain-btn { border-color: rgba(244, 244, 246, 0.22); }
    }
    .tray-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(17, 17, 19, 0.11);
      font-size: 13px;
      font-weight: 700;
    }
    .tray-controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      padding: 8px 12px;
      font-size: 12px;
      border-bottom: 1px solid rgba(17, 17, 19, 0.08);
    }
    .btn {
      min-height: 44px;
      min-width: 44px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid rgba(17, 17, 19, 0.18);
      background: transparent;
      color: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:focus-visible, .pill:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    .tray-body { overflow: auto; padding: 6px 12px 12px; }
    .table-viewer-tray {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: min(640px, calc(100vw - 28px));
      max-height: min(75vh, 520px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.92);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid #DBE4DF;
      box-shadow: 0 16px 40px rgba(15, 23, 42, 0.18);
      pointer-events: auto;
      overflow: hidden;
      z-index: 8;
    }
    .cell-min {
      color: #09744D !important;
      background: #E2F4EB !important;
      font-weight: 700 !important;
      border-radius: 4px;
      padding: 2px 4px;
    }
    .table-filter-input {
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid #DBE4DF;
      background: #FFFFFF;
      color: inherit;
      font-size: 12px;
      min-width: 140px;
    }
    .toast-overlay {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      padding: 8px 16px;
      border-radius: 999px;
      background: #0F172A;
      color: #FFFFFF;
      font-size: 12px;
      font-weight: 600;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
      z-index: 9999;
      pointer-events: none;
      animation: fadeInOut 2.5s forwards;
    }
    @keyframes fadeInOut {
      0% { opacity: 0; transform: translate(-50%, 10px); }
      15% { opacity: 1; transform: translate(-50%, 0); }
      85% { opacity: 1; transform: translate(-50%, 0); }
      100% { opacity: 0; transform: translate(-50%, -8px); }
    }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 4px; border-bottom: 1px solid rgba(128,128,128,0.16); }
    th { cursor: pointer; user-select: none; }

    /* --- Ambient On-Page Intelligence HUD (Shadow DOM) --- */
    .ambient-hud {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 2147483647;
      max-width: 340px;
      pointer-events: auto;
      font-family: "Webx Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
    }
    .ambient-pill {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.94);
      color: #0F172A;
      border: 1px solid rgba(5, 150, 105, 0.35);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      box-sizing: border-box;
      animation: ambientIn 240ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    @media (prefers-color-scheme: dark) {
      .ambient-pill {
        background: rgba(15, 23, 42, 0.92);
        color: #F8FAFC;
        border-color: rgba(16, 185, 129, 0.42);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
      }
    }
    @keyframes ambientIn {
      from { opacity: 0; transform: translateY(10px) scale(0.96); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }
    .ambient-top {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 28px;
    }
    .ambient-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #059669;
      flex-shrink: 0;
      box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.22);
      animation: ambientPulse 2s ease-in-out infinite;
    }
    @keyframes ambientPulse {
      0%, 100% { box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.22); }
      50%       { box-shadow: 0 0 0 6px rgba(5, 150, 105, 0.38); }
    }
    .ambient-obs {
      flex: 1;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.3;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ambient-collapse-btn {
      min-width: 44px;
      min-height: 44px;
      border-radius: 12px;
      border: 1px solid transparent;
      background: transparent;
      color: inherit;
      opacity: 0.72;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .ambient-collapse-btn:hover {
      opacity: 1;
      background: rgba(148, 163, 184, 0.16);
    }
    .ambient-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ambient-chip {
      min-height: 44px;
      min-width: 44px;
      padding: 0 12px;
      border-radius: 12px;
      border: 1px solid rgba(5, 150, 105, 0.32);
      background: rgba(5, 150, 105, 0.10);
      color: #065F46;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
    }
    .ambient-chip.primary {
      background: #059669;
      color: #FFFFFF;
      border-color: #059669;
    }
    .ambient-chip:hover { filter: brightness(1.07); }
    @media (prefers-color-scheme: dark) {
      .ambient-chip { color: #A7F3D0; background: rgba(16, 185, 129, 0.16); }
      .ambient-chip.primary { background: #059669; color: #FFFFFF; }
    }
    .ambient-mic-btn {
      min-width: 44px;
      min-height: 44px;
      border-radius: 12px;
      border: 1px solid rgba(5, 150, 105, 0.4);
      background: rgba(5, 150, 105, 0.14);
      color: #059669;
      font-size: 16px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-left: auto;
    }
    .ambient-mic-btn[data-listening="true"] {
      background: #059669;
      color: #FFFFFF;
      box-shadow: 0 0 0 4px rgba(5, 150, 105, 0.28);
    }
    .ambient-progress-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ambient-progress-label {
      font-size: 11.5px;
      font-weight: 600;
      color: #059669;
    }
    @media (prefers-color-scheme: dark) {
      .ambient-progress-label { color: #34D399; }
    }
    .ambient-progress-track {
      height: 5px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.25);
      overflow: hidden;
    }
    .ambient-progress-fill {
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: linear-gradient(90deg, #059669, #34D399);
      transition: width 200ms ease;
    }
    .ambient-caption {
      font-size: 11.5px;
      line-height: 1.35;
      opacity: 0.9;
      max-height: 76px;
      overflow-y: auto;
      padding: 6px 8px;
      border-radius: 10px;
      background: rgba(148, 163, 184, 0.12);
    }
    .ambient-orb {
      width: 44px;
      height: 44px;
      min-width: 44px;
      min-height: 44px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.25);
      background: radial-gradient(circle at 30% 30%, #10B981, #059669 70%);
      color: #FFFFFF;
      font-size: 13px;
      font-weight: 800;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 24px rgba(5, 150, 105, 0.40);
    }
    .sel-micro-pill {
      position: fixed;
      z-index: 2147483647;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border-radius: 12px;
      background: rgba(15, 23, 42, 0.94);
      color: #F8FAFC;
      border: 1px solid rgba(16, 185, 129, 0.45);
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.35);
      backdrop-filter: blur(14px);
    }
    .sel-micro-btn {
      min-height: 44px;
      min-width: 44px;
      padding: 0 11px;
      border-radius: 9px;
      border: none;
      background: transparent;
      color: #F8FAFC;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .sel-micro-btn.primary {
      background: #059669;
      color: #FFFFFF;
    }

    /* --- Minimal On-Screen Listening HUD (Closed Shadow DOM) --- */
    .voice-aura {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 28px;
      pointer-events: none;
      z-index: 2147483646;
      background: radial-gradient(ellipse 65% 100% at 50% 100%, rgba(5, 150, 105, 0.32) 0%, transparent 78%);
      opacity: 0;
      transition: opacity 180ms ease;
    }
    .voice-aura::after {
      content: "";
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 3px;
      background: linear-gradient(90deg, transparent 5%, #059669 35%, #10b981 50%, #059669 65%, transparent 95%);
    }
    .voice-aura[data-state="listening"] {
      opacity: 0.85;
      animation: voiceAuraBreathe 2.1s ease-in-out infinite;
    }
    .voice-aura[data-state="thinking"] {
      opacity: 0.65;
    }
    .voice-aura[data-state="speaking"] {
      opacity: 0.45;
    }
    @keyframes voiceAuraBreathe {
      0%, 100% { opacity: 0.65; }
      50% { opacity: 0.92; }
    }

    .voice-pill {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      height: 44px;
      min-height: 44px;
      padding: 0 16px 0 12px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.88);
      color: #F8FAFC;
      border: 1px solid rgba(5, 150, 105, 0.45);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      display: inline-flex;
      align-items: center;
      gap: 10px;
      pointer-events: auto;
      cursor: pointer;
      z-index: 2147483647;
      box-sizing: border-box;
      animation: voicePillIn 200ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
      transition: opacity 150ms ease, box-shadow 180ms ease;
    }
    @media (prefers-color-scheme: light) {
      .voice-pill {
        background: rgba(255, 255, 255, 0.92);
        color: #0F172A;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
      }
    }
    @keyframes voicePillIn {
      from { opacity: 0; transform: translateX(-50%) translateY(14px) scale(0.94); }
      to   { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
    }
    .voice-pill.closing {
      opacity: 0;
      pointer-events: none;
    }
    .voice-pill.barge-flash {
      box-shadow: 0 0 0 5px rgba(16, 185, 129, 0.55), 0 12px 32px rgba(5, 150, 105, 0.45);
    }
    .voice-dot-wrap {
      position: relative;
      width: 14px;
      height: 14px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .voice-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #059669;
    }
    .voice-ripple {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      border: 1.5px solid #10b981;
      animation: voiceRipple 1.4s ease-out infinite;
    }
    @keyframes voiceRipple {
      0% { transform: scale(0.7); opacity: 0.9; }
      100% { transform: scale(1.75); opacity: 0; }
    }
    .voice-eq {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 20px;
      flex-shrink: 0;
    }
    .voice-eq-bar {
      width: 3px;
      height: 8px;
      border-radius: 999px;
      background: #10b981;
      transition: height 75ms ease;
    }
    .voice-pill[data-state="listening"]:not([data-live-rms="true"]) .voice-eq-bar {
      animation: voiceSine 0.9s ease-in-out infinite;
    }
    .voice-pill[data-state="listening"]:not([data-live-rms="true"]) .voice-eq-bar:nth-child(2) { animation-delay: 0.14s; }
    .voice-pill[data-state="listening"]:not([data-live-rms="true"]) .voice-eq-bar:nth-child(3) { animation-delay: 0.28s; }
    .voice-pill[data-state="listening"]:not([data-live-rms="true"]) .voice-eq-bar:nth-child(4) { animation-delay: 0.42s; }
    .voice-pill[data-state="listening"]:not([data-live-rms="true"]) .voice-eq-bar:nth-child(5) { animation-delay: 0.56s; }
    @keyframes voiceSine {
      0%, 100% { height: 6px; }
      50% { height: 19px; }
    }
    .voice-pill[data-state="speaking"] .voice-eq-bar {
      animation: voiceSpeakBar 1.1s ease-in-out infinite;
    }
    .voice-pill[data-state="speaking"] .voice-eq-bar:nth-child(2) { animation-delay: 0.18s; }
    .voice-pill[data-state="speaking"] .voice-eq-bar:nth-child(3) { animation-delay: 0.36s; }
    .voice-pill[data-state="speaking"] .voice-eq-bar:nth-child(4) { animation-delay: 0.54s; }
    .voice-pill[data-state="speaking"] .voice-eq-bar:nth-child(5) { animation-delay: 0.72s; }
    @keyframes voiceSpeakBar {
      0%, 100% { height: 7px; opacity: 0.65; }
      50% { height: 14px; opacity: 1; }
    }
    .voice-think-dots {
      display: none;
      align-items: center;
      gap: 4px;
    }
    .voice-pill[data-state="thinking"] .voice-eq { display: none; }
    .voice-pill[data-state="thinking"] .voice-think-dots { display: inline-flex; }
    .voice-think-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: #10b981;
      animation: voiceThinkPulse 0.9s ease-in-out infinite;
    }
    .voice-think-dot:nth-child(2) { animation-delay: 0.18s; }
    .voice-think-dot:nth-child(3) { animation-delay: 0.36s; }
    @keyframes voiceThinkPulse {
      0%, 100% { opacity: 0.3; transform: scale(0.85); }
      50% { opacity: 1; transform: scale(1.2); }
    }
    .voice-label {
      font-size: 12.5px;
      font-weight: 600;
      max-width: 240px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: opacity 120ms ease;
    }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
    @media (prefers-contrast: more), (forced-colors: active) {
      .tray, .pill, .why-pop { background: Canvas !important; color: CanvasText !important; border: 2px solid ButtonText !important; backdrop-filter: none !important; }
      .hl-box { border: 3px solid Highlight !important; }
    }
  `;

  let host = null;
  let shadow = null;
  let rootEl = null;
  let liveEl = null;
  let ambientEl = null;
  let selEl = null;
  let voiceHudEl = null;
  let voiceAuraEl = null;
  let voiceBlob = null;
  let voiceHudState = { state: "idle", transcript: "", level: 0 };
  let ambientState = {
    ctx: null,
    collapsed: false,
    listening: false,
    turnSeq: 0,
    history: [],
    currentAudio: null,
    liveText: "",
    progressPct: 0,
    progressText: "",
    captionText: "",
    recognition: null,
  };
  let currentData = null;
  let lastRenderedData = null;
  let hiddenByUser = false;
  let sortState = { key: "score", asc: false };
  let filterInStock = false;
  let filterStructured = false;
  let priceWeight = 50;
  let rafId = 0;
  let mutTimer = null;
  let mutObs = null;
  let resizeObs = null;
  let observersAttached = false;
  const HOST_ATTR = `data-wxh-${Math.random().toString(36).slice(2, 10)}`;

  function isSensitiveField(el) {
    if (!el || !(el instanceof Element)) return false;
    if (
      el.matches(
        'input[type="password"], input[autocomplete*="cc-number"], input[autocomplete*="cc-csc"], input[autocomplete*="current-password"], input[autocomplete*="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="password" i]'
      )
    ) {
      return true;
    }
    if (el.tagName && el.tagName.toLowerCase() === "iframe") {
      const meta = [
        el.getAttribute("src"),
        el.getAttribute("name"),
        el.getAttribute("id"),
        el.getAttribute("title"),
        el.getAttribute("allow"),
      ]
        .filter(Boolean)
        .join(" ");
      if (/stripe|paypal|braintree|adyen|checkout|square|razorpay|payment|card/i.test(meta)) {
        return true;
      }
    }
    return false;
  }

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "1");
    // Top-layer Popover API with fixed-layer fallback
    try {
      host.setAttribute("popover", "manual");
    } catch (_e) {
      // Fallback handled by fixed positioning in shadow CSS.
    }
    shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLES;
    rootEl = document.createElement("div");
    rootEl.className = "webx-root";
    liveEl = document.createElement("div");
    liveEl.className = "sr-only";
    liveEl.setAttribute("aria-live", "polite");
    shadow.appendChild(style);
    shadow.appendChild(liveEl);
    shadow.appendChild(rootEl);
    (document.body || document.documentElement).appendChild(host);
    try {
      if (typeof host.showPopover === "function") host.showPopover();
    } catch (_e) {
      // Top-layer fallback: .webx-root already uses position:fixed; z-index:2147483647.
    }
  }

  function announce(msg) {
    if (liveEl && msg) liveEl.textContent = msg;
  }

  function scheduleGeometrySync() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (currentData && !hiddenByUser) renderContent();
    });
  }

  function restore() {
    if (host && host.isConnected) {
      hiddenByUser = false;
      if (rootEl) rootEl.style.display = "block";
      announce("Webx overlay restored");
      return true;
    }
    if (lastRenderedData) {
      render(lastRenderedData);
      return Boolean(host && host.isConnected);
    }
    return false;
  }

  function toggle() {
    if (!host || !host.isConnected) {
      return !restore();
    }
    hiddenByUser = !hiddenByUser;
    if (rootEl) rootEl.style.display = hiddenByUser ? "none" : "block";
    announce(hiddenByUser ? "Webx overlay hidden" : "Webx overlay shown");
    return hiddenByUser;
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && host) {
      destroy();
    }
  }

  function onFocusIn(e) {
    if (isSensitiveField(e.target) || isSensitiveField(document.activeElement)) {
      hiddenByUser = true;
      if (rootEl) rootEl.style.display = "none";
      if (ambientEl) ambientEl.style.display = "none";
      if (selEl) selEl.style.display = "none";
      announce("Webx overlay auto-hidden on sensitive input");
    }
  }

  function onWindowBlur() {
    // Cross-origin iframe focus triggers window blur with activeElement === iframe
    setTimeout(() => {
      if (isSensitiveField(document.activeElement)) {
        hiddenByUser = true;
        if (rootEl) rootEl.style.display = "none";
        if (ambientEl) ambientEl.style.display = "none";
        if (selEl) selEl.style.display = "none";
        announce("Webx overlay auto-hidden on payment/login frame");
      }
    }, 0);
  }

  function attachObservers() {
    if (observersAttached) return;
    observersAttached = true;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("blur", onWindowBlur, true);
    window.addEventListener("scroll", scheduleGeometrySync, { passive: true, capture: true });
    window.addEventListener("resize", scheduleGeometrySync, { passive: true });
    window.addEventListener("pagehide", destroy, { once: true });

    if (typeof ResizeObserver === "function") {
      resizeObs = new ResizeObserver(scheduleGeometrySync);
      resizeObs.observe(document.documentElement);
    }
    if (typeof MutationObserver === "function") {
      mutObs = new MutationObserver(() => {
        if (mutTimer) clearTimeout(mutTimer);
        mutTimer = setTimeout(scheduleGeometrySync, 140);
      });
      if (document.body) {
        mutObs.observe(document.body, { childList: true, subtree: true, attributes: false });
      }
    }
  }

  function showOverlayToast(text) {
    if (!rootEl) return;
    const existing = rootEl.querySelector(".toast-overlay");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.className = "toast-overlay";
    toast.textContent = text;
    rootEl.appendChild(toast);
    setTimeout(() => { if (toast.isConnected) toast.remove(); }, 2500);
  }

  function renderContent() {
    if (!rootEl || !currentData) return;
    rootEl.innerHTML = "";
    rootEl.style.display = hiddenByUser ? "none" : "block";

    // 0. Focus Mode SVG scrim (dims viewport except main content & evidence highlights)
    if (currentData.focusMode) {
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "focus-scrim");
      svg.setAttribute("viewBox", `0 0 ${window.innerWidth} ${window.innerHeight}`);
      svg.setAttribute("preserveAspectRatio", "none");
      const defs = document.createElementNS(svgNS, "defs");
      const mask = document.createElementNS(svgNS, "mask");
      const maskId = "webx-focus-mask";
      mask.setAttribute("id", maskId);
      const fullRect = document.createElementNS(svgNS, "rect");
      fullRect.setAttribute("x", "0");
      fullRect.setAttribute("y", "0");
      fullRect.setAttribute("width", String(window.innerWidth));
      fullRect.setAttribute("height", String(window.innerHeight));
      fullRect.setAttribute("fill", "white");
      mask.appendChild(fullRect);

      const punchHole = (el, pad = 8) => {
        if (!el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        const hole = document.createElementNS(svgNS, "rect");
        hole.setAttribute("x", String(Math.max(0, r.left - pad)));
        hole.setAttribute("y", String(Math.max(0, r.top - pad)));
        hole.setAttribute("width", String(r.width + pad * 2));
        hole.setAttribute("height", String(r.height + pad * 2));
        hole.setAttribute("rx", "10");
        hole.setAttribute("fill", "black");
        mask.appendChild(hole);
      };

      if (currentData.focusMainElement) {
        punchHole(currentData.focusMainElement, 10);
      }
      for (const ev of currentData.evidenceHighlights || []) {
        if (ev && ev.element) punchHole(ev.element, 8);
      }

      defs.appendChild(mask);
      svg.appendChild(defs);
      const scrimRect = document.createElement("rect");
      scrimRect.setAttribute("x", "0");
      scrimRect.setAttribute("y", "0");
      scrimRect.setAttribute("width", String(window.innerWidth));
      scrimRect.setAttribute("height", String(window.innerHeight));
      scrimRect.setAttribute("fill", "rgba(9, 12, 18, 0.72)");
      scrimRect.setAttribute("mask", `url(#${maskId})`);
      svg.appendChild(scrimRect);
      rootEl.appendChild(svg);
    }

    // 1. Source element highlight boxes (drawn in shadow DOM, never touching page DOM)
    for (const target of currentData.highlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "hl-box";
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);
    }

    // 1b. Form Autopilot filled input highlights (and amber badge for drafted textareas)
    for (const target of currentData.filledHighlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "filled-box";
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);
      if (target.drafted) {
        const wrap = document.createElement("div");
        wrap.className = "card-badge-wrap draft-badge-wrap";
        wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 240, rect.left))}px`;
        wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
        const pill = document.createElement("span");
        pill.className = "pill pill-warn";
        pill.textContent = target.label || "Drafted from Vault — review";
        wrap.appendChild(pill);
        rootEl.appendChild(wrap);
      }
    }

    // 1b-2. Self-Healed Skill element highlights
    for (const target of currentData.healedHighlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "healed-target-lock";
      box.style.left = `${Math.max(0, rect.left - 4)}px`;
      box.style.top = `${Math.max(0, rect.top - 4)}px`;
      box.style.width = `${rect.width + 8}px`;
      box.style.height = `${rect.height + 8}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap healed-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 260, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = "pill pill-best";
      pill.textContent = target.label || "✓ Healed via semantic fingerprint";
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 1c. Task Mode evidence highlights
    for (let idx = 0; idx < (currentData.evidenceHighlights || []).length; idx++) {
      const ev = currentData.evidenceHighlights[idx];
      const el = ev && ev.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "evidence-box";
      box.style.left = `${Math.max(0, rect.left - 4)}px`;
      box.style.top = `${Math.max(0, rect.top - 4)}px`;
      box.style.width = `${rect.width + 8}px`;
      box.style.height = `${rect.height + 8}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 220, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = "pill evidence-pill";
      pill.textContent = ev.label || `Cited Answer · #${idx + 1}`;
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 1d. Trap & Cookie Shield warning badges (separate from cardBadges tier gating)
    for (const trap of currentData.trapBadges || []) {
      const el = trap && trap.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const isDanger = trap.severity === "danger" || trap.category === "confirmshaming";
      const box = document.createElement("div");
      box.className = `trap-box${isDanger ? " trap-box-danger" : ""}`;
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap trap-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 240, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = `pill ${isDanger ? "pill-danger" : "pill-warn"}`;
      pill.textContent = trap.label || "Warning";
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 2. Surface A: Per-card badges on listing pages (only for Tier 1-2 at medium+ confidence, never when trayOnly)
    if (!currentData.trayOnly) {
      for (const card of currentData.cardBadges || []) {
        const tier = card && (card.tier || "structured");
        const conf = card && (card.confidence || "high");
        if (!["structured", "listing"].includes(tier) || !["high", "medium"].includes(conf)) continue;
        const el = card && card.element;
        if (!el || !el.isConnected) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width < 20) continue;
        const wrap = document.createElement("div");
        wrap.className = "card-badge-wrap";
        wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 220, rect.left + 6))}px`;
        wrap.style.top = `${Math.max(4, rect.top + 6)}px`;

        if (card.badge) {
          const pill = document.createElement("span");
          pill.className = `pill ${card.badge === "Best Value" ? "pill-best" : "pill-low"}`;
          pill.textContent = card.badge;
          wrap.appendChild(pill);
        }
        if (card.ratingText) {
          const rpill = document.createElement("span");
          rpill.className = "pill";
          rpill.textContent = card.ratingText;
          wrap.appendChild(rpill);
        }
        if (card.why) {
          const whyBtn = document.createElement("button");
          whyBtn.type = "button";
          whyBtn.className = "pill";
          whyBtn.textContent = "Why?";
          whyBtn.addEventListener("click", () => {
            const pop = document.createElement("div");
            pop.className = "why-pop";
            pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 290, rect.left + 6))}px`;
            pop.style.top = `${Math.min(window.innerHeight - 120, rect.top + 54)}px`;
            pop.textContent = card.why;
            rootEl.appendChild(pop);
          });
          wrap.appendChild(whyBtn);
        }
        rootEl.appendChild(wrap);
      }
    }

    // 3. Surface B: "#N of M" pill on product tab
    if (currentData.rankLabel) {
      const rankPill = document.createElement("div");
      rankPill.className = "pill pill-rank";
      rankPill.textContent = currentData.rankLabel;
      rootEl.appendChild(rankPill);
    }

    // 3b. Subtle floating "×" dismiss pill on on-page overlay
    const hasAnyContent = Boolean(
      (Array.isArray(currentData.cards) && currentData.cards.length) ||
      (Array.isArray(currentData.trapBadges) && currentData.trapBadges.length) ||
      (Array.isArray(currentData.evidenceBoxes) && currentData.evidenceBoxes.length) ||
      (Array.isArray(currentData.healedTargets) && currentData.healedTargets.length) ||
      (Array.isArray(currentData.draftedTargets) && currentData.draftedTargets.length) ||
      currentData.rankLabel ||
      currentData.tableViewer
    );
    if (hasAnyContent) {
      const dismissPill = document.createElement("button");
      dismissPill.type = "button";
      dismissPill.className = "pill pill-dismiss";
      dismissPill.setAttribute("aria-label", "Dismiss overlay");
      dismissPill.setAttribute("title", "Dismiss overlay (Esc)");
      dismissPill.textContent = "×";
      dismissPill.addEventListener("click", destroy);
      if (currentData.rankLabel) {
        const rEl = rootEl.querySelector(".pill-rank");
        if (rEl) rEl.style.right = "56px";
      }
      rootEl.appendChild(dismissPill);
    }

    // 4. Surface B: Docked comparison tray
    if (Array.isArray(currentData.items) && currentData.items.length) {
      const tray = document.createElement("section");
      tray.className = "tray";
      tray.setAttribute("aria-label", "Webx comparison tray");

      const head = document.createElement("div");
      head.className = "tray-head";
      const title = document.createElement("span");
      const queryPrefix = currentData.queryLabel ? `${currentData.queryLabel} · ` : "";
      const baseTitle = queryPrefix + (currentData.reason || `Webx Compare (${currentData.items.length})`);
      title.textContent = currentData.trayOnly
        ? `${baseTitle} · ${currentData.anchorState || "can't anchor badges on this page"}`
        : baseTitle;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn";
      closeBtn.setAttribute("aria-label", "Dismiss overlay");
      closeBtn.textContent = "Close";
      closeBtn.addEventListener("click", destroy);
      head.appendChild(title);
      head.appendChild(closeBtn);
      tray.appendChild(head);

      const controls = document.createElement("div");
      controls.className = "tray-controls";

      const stockBtn = document.createElement("button");
      stockBtn.type = "button";
      stockBtn.className = "btn";
      stockBtn.textContent = filterInStock ? "In-stock: ON" : "In-stock only";
      stockBtn.addEventListener("click", () => { filterInStock = !filterInStock; renderContent(); });

      const structBtn = document.createElement("button");
      structBtn.type = "button";
      structBtn.className = "btn";
      structBtn.textContent = filterStructured ? "Structured: ON" : "Structured only";
      structBtn.addEventListener("click", () => { filterStructured = !filterStructured; renderContent(); });

      const sliderLabel = document.createElement("label");
      sliderLabel.textContent = `Price priority ${priceWeight}% `;
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "100";
      slider.value = String(priceWeight);
      slider.style.minHeight = "44px";
      slider.addEventListener("input", () => { priceWeight = Number(slider.value); renderContent(); });
      sliderLabel.appendChild(slider);

      controls.appendChild(stockBtn);
      controls.appendChild(structBtn);
      controls.appendChild(sliderLabel);
      tray.appendChild(controls);

      const body = document.createElement("div");
      body.className = "tray-body";
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const headTr = document.createElement("tr");
      const cols = [
        ["Rank", "rank"],
        ["Product", "title"],
        ["Price", "priceValue"],
        ["Rating (reviews)", "rating"],
        ["Score", "score"],
        ["Tab", null],
      ];
      for (const [label, key] of cols) {
        const th = document.createElement("th");
        th.textContent = label;
        if (key) {
          th.setAttribute("data-k", key);
          th.addEventListener("click", () => {
            sortState = { key, asc: sortState.key === key ? !sortState.asc : (key === "priceValue" || key === "rank") };
            renderContent();
          });
        }
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);
      const tbody = document.createElement("tbody");
      table.appendChild(thead);
      table.appendChild(tbody);
      let rows = currentData.items.filter((item) => {
        if (filterInStock && item.availability === "OutOfStock") return false;
        if (filterStructured && item.confidence !== "high" && !item.rating) return false;
        return true;
      });
      const validPrices = rows.map((r) => Number(r.price_num || r.priceValue || 0)).filter((p) => p > 0);
      const minP = validPrices.length ? Math.min(...validPrices) : 1;
      const pw = priceWeight / 100;
      rows = rows.map((r) => {
        const baseScore = Number(r.score || r.valueIndex || 50);
        const pVal = Number(r.price_num || r.priceValue || 0);
        const pNorm = pVal > 0 ? Math.min(100, (minP / pVal) * 100) : 50;
        return { ...r, _dynScore: Math.round(baseScore * (1 - pw * 0.65) + pNorm * (pw * 0.65)) };
      });
      rows.sort((a, b) => {
        if (sortState.key === "priceValue") {
          const na = Number(a.price_num || a.priceValue || Infinity);
          const nb = Number(b.price_num || b.priceValue || Infinity);
          return sortState.asc ? na - nb : nb - na;
        }
        if (sortState.key === "rating") {
          const ra = Number(a.rating || 0);
          const rb = Number(b.rating || 0);
          return sortState.asc ? ra - rb : rb - ra;
        }
        if (sortState.key === "rank" || sortState.key === "score") {
          return (b._dynScore || 0) - (a._dynScore || 0);
        }
        return sortState.asc
          ? String(a[sortState.key] || "").localeCompare(String(b[sortState.key] || ""))
          : String(b[sortState.key] || "").localeCompare(String(a[sortState.key] || ""));
      });

      rows.forEach((item, idx) => {
        const tr = document.createElement("tr");
        const ratText = item.rating
          ? `★ ${Number(item.rating).toFixed(1)} (${Number(item.review_count || item.reviewCount || 0).toLocaleString()})`
          : "no rating on card";
        const prodText = `[${item.site || item.host || "Web"}] ${String(item.title || "—").slice(0, 44)}`;
        for (const val of [`#${idx + 1}`, prodText, item.price || "couldn't read", ratText, `${item._dynScore}/100`]) {
          const td = document.createElement("td");
          td.textContent = val;
          tr.appendChild(td);
        }
        const tdBtn = document.createElement("td");
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn";
        openBtn.textContent = item.isCurrentTab && item.cardIdx !== undefined
          ? "Jump to card"
          : (item.tabId && item.cardIdx !== undefined ? "Switch to tab & highlight" : "Open");
        openBtn.addEventListener("click", () => {
          if (item.isCurrentTab && typeof item.onJump === "function") {
            item.onJump();
          } else if (item.tabId) {
            try {
              const msgType = item.cardIdx !== undefined ? "tab:focusAndHighlight" : "tab:focus";
              chrome.runtime.sendMessage({ __webx: true, type: msgType, payload: { tabId: item.tabId, cardIdx: item.cardIdx } });
            } catch (_e) { }
          }
        });
        tdBtn.appendChild(openBtn);
        tr.appendChild(tdBtn);
        tbody.appendChild(tr);
      });

      body.appendChild(table);
      tray.appendChild(body);
      tray.appendChild(document.createTextNode(""));
      rootEl.appendChild(tray);
    }

    // 5. Cursor Explain glass tooltip (viewport-clamped, <= 2 lines)
    if (currentData.explainTooltip) {
      const tip = currentData.explainTooltip;
      const anchorEl = tip.element;
      let anchorRect = tip.rect || null;
      if (anchorEl && anchorEl.isConnected) {
        anchorRect = anchorEl.getBoundingClientRect();
      }
      if (anchorRect) {
        const card = document.createElement("aside");
        card.className = "explain-card";
        if (tip.mismatchWarning) card.classList.add("explain-card-danger");
        else if (tip.risk === "caution") card.classList.add("explain-card-caution");
        card.setAttribute("role", "status");
        card.setAttribute("aria-label", "Webx Cursor Explain");

        const cardW = 320;
        const cardH = 112;
        const left = Math.max(8, Math.min(window.innerWidth - cardW - 8, anchorRect.left));
        const belowTop = anchorRect.bottom + 8;
        const top = belowTop + cardH <= window.innerHeight - 8
          ? belowTop
          : Math.max(8, anchorRect.top - cardH - 8);
        card.style.left = `${left}px`;
        card.style.top = `${top}px`;

        const head = document.createElement("div");
        head.className = "explain-head";
        const typeBadge = document.createElement("span");
        typeBadge.className = "explain-badge";
        typeBadge.textContent = tip.typeLabel || "Explain";
        head.appendChild(typeBadge);

        if (tip.mismatchWarning) {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-danger";
          warnBadge.textContent = "Domain mismatch";
          head.appendChild(warnBadge);
        } else if (tip.irreversible) {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-caution";
          warnBadge.textContent = "Irreversible action";
          head.appendChild(warnBadge);
        } else if (tip.risk === "caution") {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-caution";
          warnBadge.textContent = "Caution";
          head.appendChild(warnBadge);
        }
        card.appendChild(head);

        const p1 = document.createElement("p");
        p1.className = "explain-line explain-line1";
        p1.textContent = tip.line1 || "";
        card.appendChild(p1);

        if (tip.line2) {
          const p2 = document.createElement("p");
          p2.className = "explain-line explain-line2";
          p2.textContent = tip.line2;
          card.appendChild(p2);
        }

        const actions = document.createElement("div");
        actions.className = "explain-actions";
        const speakBtn = document.createElement("button");
        speakBtn.type = "button";
        speakBtn.className = "explain-btn explain-speak-btn";
        speakBtn.setAttribute("aria-label", "Read explanation aloud");
        speakBtn.textContent = "🔊 Read aloud";
        speakBtn.addEventListener("click", () => {
          const spoken = [tip.line1, tip.line2].filter(Boolean).join(". ");
          if (typeof tip.onSpeak === "function") {
            tip.onSpeak(spoken);
          } else {
            try {
              chrome.runtime.sendMessage({ __webx: true, type: "explain:speak", payload: { text: spoken } }, (reply) => {
                if (reply && reply.bridgeOffline && !reply.dataUrl && typeof window.speechSynthesis !== "undefined") {
                  try {
                    window.speechSynthesis.cancel();
                    window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
                  } catch (_e) { }
                }
              });
            } catch (_e) { }
          }
        });
        actions.appendChild(speakBtn);

        if (tip.cleanUrl) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "explain-btn explain-copy-btn";
          copyBtn.textContent = "Copy clean link";
          copyBtn.addEventListener("click", () => {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              navigator.clipboard.writeText(tip.cleanUrl).catch(() => { });
            }
            copyBtn.textContent = "Copied clean link";
          });
          actions.appendChild(copyBtn);
        }

        card.appendChild(actions);
        card.addEventListener("mouseenter", () => {
          if (typeof tip.onCardEnter === "function") tip.onCardEnter();
        });
        card.addEventListener("mouseleave", () => {
          if (typeof tip.onCardLeave === "function") tip.onCardLeave();
        });
        rootEl.appendChild(card);
      }
    }

    // 6. Interactive Table Ripper Viewer
    if (currentData.tableViewer) {
      const tvData = currentData.tableViewer;
      const tray = document.createElement("section");
      tray.className = "table-viewer-tray";
      tray.setAttribute("aria-label", "Webx Table Ripper");

      const head = document.createElement("div");
      head.className = "tray-head";
      const title = document.createElement("span");
      const rCount = tvData.rowCount || (tvData.rows ? tvData.rows.length : 0);
      const cCount = tvData.colCount || (tvData.headers ? tvData.headers.length : 0);
      title.textContent = `Table Ripper (${rCount} rows, ${cCount} cols)`;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn";
      closeBtn.textContent = "✕ Close";
      closeBtn.addEventListener("click", destroy);
      head.appendChild(title);
      head.appendChild(closeBtn);
      tray.appendChild(head);

      const controls = document.createElement("div");
      controls.className = "tray-controls";

      const filterInput = document.createElement("input");
      filterInput.type = "text";
      filterInput.className = "table-filter-input";
      filterInput.placeholder = "Filter rows…";
      controls.appendChild(filterInput);

      const sheetsBtn = document.createElement("button");
      sheetsBtn.type = "button";
      sheetsBtn.className = "btn";
      sheetsBtn.style.color = "#09744D";
      sheetsBtn.style.borderColor = "#0D9462";
      sheetsBtn.textContent = "Open in Google Sheets";
      sheetsBtn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(tvData.tsv || "");
          }
        } catch (_e) { }
        try {
          chrome.runtime.sendMessage({ __webx: true, type: "table:openSheets", tsv: tvData.tsv });
        } catch (_e) { }
        showOverlayToast("Table copied — press Ctrl+V in Google Sheets");
      });
      controls.appendChild(sheetsBtn);

      const mdBtn = document.createElement("button");
      mdBtn.type = "button";
      mdBtn.className = "btn";
      mdBtn.textContent = "Copy Markdown";
      mdBtn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(tvData.markdown || "");
          }
        } catch (_e) { }
        showOverlayToast("Markdown table copied to clipboard");
      });
      controls.appendChild(mdBtn);
      tray.appendChild(controls);

      const body = document.createElement("div");
      body.className = "tray-body";
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const trHead = document.createElement("tr");

      let currentSortCol = -1;
      let sortAsc = true;
      let filterText = "";

      const thEls = (tvData.headers || []).map((h, cIdx) => {
        const th = document.createElement("th");
        th.style.cursor = "pointer";
        th.style.userSelect = "none";
        th.textContent = h;
        th.addEventListener("click", () => {
          if (currentSortCol === cIdx) {
            sortAsc = !sortAsc;
          } else {
            currentSortCol = cIdx;
            sortAsc = true;
          }
          updateTable();
        });
        trHead.appendChild(th);
        return th;
      });
      thead.appendChild(trHead);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      table.appendChild(tbody);
      body.appendChild(table);
      tray.appendChild(body);

      function updateTable() {
        tbody.innerHTML = "";
        thEls.forEach((th, cIdx) => {
          const baseName = tvData.headers[cIdx];
          th.textContent = cIdx === currentSortCol ? `${baseName} ${sortAsc ? "▲" : "▼"}` : baseName;
        });

        let rows = [...(tvData.rows || [])];
        if (filterText) {
          const q = filterText.toLowerCase();
          rows = rows.filter((r) => r.some((cell) => String(cell || "").toLowerCase().includes(q)));
        }

        if (currentSortCol >= 0) {
          const isNum = (tvData.numericCols || []).includes(currentSortCol);
          rows.sort((a, b) => {
            const va = a[currentSortCol] || "";
            const vb = b[currentSortCol] || "";
            if (isNum) {
              const na = parseFloat(va.replace(/[^0-9.-]/g, "")) || 0;
              const nb = parseFloat(vb.replace(/[^0-9.-]/g, "")) || 0;
              return sortAsc ? na - nb : nb - na;
            }
            return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
          });
        }

        const minSet = new Set((tvData.minCells || []).map((m) => `${m.value}::${m.col}`));

        for (const row of rows) {
          const tr = document.createElement("tr");
          row.forEach((cell, cIdx) => {
            const td = document.createElement("td");
            td.textContent = cell;
            if (minSet.has(`${cell}::${cIdx}`)) {
              td.className = "cell-min";
              td.title = "Lowest numeric value in column";
            }
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
      }

      filterInput.addEventListener("input", (e) => {
        filterText = e.target.value.trim();
        updateTable();
      });

      updateTable();
      rootEl.appendChild(tray);
    }

    // 7. Freehand Circle-to-Search (Scrim, Lasso Canvas, Spotlight, Target-Lock & Floating Answer Box)
    if (currentData.circleSearch && circleState.active) {
      renderCircleSearchLayer();
    }
  }

  let circleState = {
    active: false,
    phase: "idle", // "lasso" | "scanning" | "result"
    points: [],
    cropRect: null,
    cropDataUrl: "",
    imageBase64: "",
    selectedText: "",
    surroundingContext: "",
    followUpDraft: "",
    vision: null,
    loading: false,
    speaking: false,
    callbacks: {},
  };

  function computeLassoRect(points) {
    if (!Array.isArray(points) || points.length < 2) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    if ((maxX - minX) < 20 || (maxY - minY) < 20) return null;
    const pad = 8;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const x = Math.max(0, Math.round(minX - pad));
    const y = Math.max(0, Math.round(minY - pad));
    const x2 = Math.min(vw, Math.round(maxX + pad));
    const y2 = Math.min(vh, Math.round(maxY + pad));
    return {
      x,
      y,
      width: Math.max(1, x2 - x),
      height: Math.max(1, y2 - y),
      viewportWidth: vw,
      viewportHeight: vh,
    };
  }

  function formatKindBadge(kind) {
    const k = String(kind || "image").toLowerCase();
    if (k === "product") return "Product";
    if (k === "chart") return "Chart";
    if (k === "text") return "Text";
    if (k === "ui") return "UI";
    return "Visual";
  }

  function extractCircleSelectionContext(rect) {
    if (!rect || !document.body) return { selectedText: "", surroundingContext: "" };
    const rLeft = rect.x;
    const rTop = rect.y;
    const rRight = rect.x + rect.width;
    const rBottom = rect.y + rect.height;

    const selectedParts = [];
    const imgLabels = [];
    const linkLabels = [];
    let selectedLen = 0;
    let anchorEl = null;

    const isGenericAlt = (txt) => /^(?:pin|image|photo|picture|thumbnail|avatar|icon|logo|graphic|untitled|\d+)$/i.test(String(txt || "").trim());
    const pushImgMeta = (el) => {
      if (!el || el.nodeType !== 1) return;
      const img = el.tagName === "IMG" ? el : (el.querySelector && el.querySelector("img"));
      if (img) {
        const alt = String(img.getAttribute("alt") || img.getAttribute("title") || "").replace(/\s+/g, " ").trim();
        if (alt && !isGenericAlt(alt) && !imgLabels.includes(alt)) imgLabels.push(alt.slice(0, 120));
      }
      const fig = el.closest ? el.closest("figure, .infobox, .thumb") : null;
      if (fig) {
        const cap = fig.querySelector("figcaption, .thumbcaption, .infobox-caption");
        const capTxt = cap ? String(cap.innerText || cap.textContent || "").replace(/\s+/g, " ").trim() : "";
        if (capTxt && !isGenericAlt(capTxt) && !imgLabels.includes(capTxt)) imgLabels.push(capTxt.slice(0, 140));
      }
      const aria = String(el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      if (aria && !isGenericAlt(aria) && !imgLabels.includes(aria)) imgLabels.push(aria.slice(0, 120));
    };

    const pushLinkMeta = (el) => {
      const a = el && el.closest ? el.closest("a[href]") : null;
      if (!a) return;
      const lt = String(a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();
      const href = String(a.getAttribute("href") || "").trim();
      if (lt && !linkLabels.includes(lt)) linkLabels.push(`${lt.slice(0, 80)}${href ? ` (${href.slice(0, 80)})` : ""}`);
    };

    // Sample center + 4 corners via elementsFromPoint to catch images, figures, and links
    try {
      const pts = [
        [rLeft + rect.width / 2, rTop + rect.height / 2],
        [rLeft + 6, rTop + 6],
        [rRight - 6, rTop + 6],
        [rLeft + 6, rBottom - 6],
        [rRight - 6, rBottom - 6],
      ];
      for (const [px, py] of pts) {
        const cx = Math.min(window.innerWidth - 1, Math.max(0, Math.round(px)));
        const cy = Math.min(window.innerHeight - 1, Math.max(0, Math.round(py)));
        const hits = document.elementsFromPoint ? document.elementsFromPoint(cx, cy) : [document.elementFromPoint(cx, cy)];
        for (const hit of hits) {
          if (!hit || (hit.closest && hit.closest("[data-wxh],[data-webx-lens-host]"))) continue;
          if (!anchorEl) anchorEl = hit;
          pushImgMeta(hit);
          pushLinkMeta(hit);
        }
      }
    } catch (_e) { }

    try {
      const imgs = Array.from(document.querySelectorAll("img"));
      for (const img of imgs) {
        if (img.closest("[data-wxh],[data-webx-lens-host]")) continue;
        const ir = img.getBoundingClientRect();
        if (ir.width <= 0 || ir.height <= 0) continue;
        if (ir.right >= rLeft && ir.left <= rRight && ir.bottom >= rTop && ir.top <= rBottom) {
          if (!anchorEl) anchorEl = img;
          pushImgMeta(img);
        }
      }
    } catch (_e) { }

    try {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let node;
      while ((node = walker.nextNode())) {
        const raw = (node.nodeValue || "").replace(/\s+/g, " ").trim();
        if (!raw) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        if (parent.closest("[data-wxh], script, style, noscript")) continue;
        const style = window.getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;

        range.selectNodeContents(node);
        const br = range.getBoundingClientRect();
        if (br.width <= 0 || br.height <= 0) continue;
        if (br.right >= rLeft && br.left <= rRight && br.bottom >= rTop && br.top <= rBottom) {
          if (!anchorEl) anchorEl = parent;
          if (!selectedParts.includes(raw) && selectedLen < 300) {
            selectedParts.push(raw);
            selectedLen += raw.length + 1;
          }
        }
      }
    } catch (_e) { }

    if (!anchorEl) {
      try {
        const cx = Math.min(window.innerWidth - 1, Math.max(0, Math.round(rLeft + rect.width / 2)));
        const cy = Math.min(window.innerHeight - 1, Math.max(0, Math.round(rTop + rect.height / 2)));
        const hit = document.elementFromPoint(cx, cy);
        if (hit && !hit.closest("[data-wxh]")) anchorEl = hit;
      } catch (_e) { }
    }

    const ctxParts = [];
    const docTitle = String(document.title || "").replace(/\s+/g, " ").trim();
    if (docTitle) ctxParts.push(`Page: ${docTitle.slice(0, 90)}`);

    if (anchorEl) {
      // Nearest heading
      let headingText = "";
      const sec = anchorEl.closest("section, article, main") || document.body;
      const headings = sec.querySelectorAll("h1, h2, h3");
      for (const h of headings) {
        if (h.closest("nav, header, aside, [role='navigation'], [role='banner'], [data-wxh]")) continue;
        const hr = h.getBoundingClientRect();
        if (hr.top <= rBottom + 40) {
          headingText = (h.innerText || h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 100);
        }
      }
      if (headingText) ctxParts.push(`Heading: ${headingText}`);

      // Enclosing table row or parent paragraph/block (excluding browser/chat chrome)
      const block = anchorEl.closest("tr, p, li, td, th, dd, dt, blockquote, figcaption");
      if (block && !block.closest("nav, header, aside, [role='navigation'], [role='banner'], [data-wxh]")) {
        const blockTxt = (block.innerText || block.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240);
        if (blockTxt) ctxParts.push(`Context: ${blockTxt}`);
      }
    }

    const docTitleClean = String(document.title || "").replace(/\s+-\s+Wikipedia$/i, "").replace(/\s+/g, " ").trim();
    const selCombined = [...imgLabels, ...selectedParts].filter(Boolean).join(" | ").slice(0, 300).trim();
    const baselineQuery = (imgLabels[0] || selectedParts[0] || docTitleClean || "").slice(0, 90).trim();
    const baselineSummary = imgLabels.length
      ? `Image: ${imgLabels[0]}${docTitleClean ? `, from ${docTitleClean}` : ""}`
      : (selectedParts.length ? selectedParts.join(" ").slice(0, 220) : (docTitleClean ? `From ${docTitleClean}` : ""));

    return {
      selectedText: selCombined,
      surroundingContext: [...ctxParts, ...linkLabels.slice(0, 2)].join(" | ").slice(0, 400).trim(),
      baselineSummary,
      baselineQuery,
    };
  }

  async function triggerCircleAnalysis(rect) {
    circleState.cropRect = rect;
    circleState.phase = "scanning";
    circleState.loading = true;
    circleState.vision = null;
    circleState.cropDataUrl = "";
    circleState.imageBase64 = "";
    circleState.followUpDraft = "";

    // Hide scrim/canvas (visibility only, no DOM mutation) for 1 frame so captureVisibleTab gets a clean frame
    if (rootEl) rootEl.style.visibility = "hidden";
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const selCtx = extractCircleSelectionContext(rect);
    circleState.selectedText = selCtx.selectedText;
    circleState.surroundingContext = selCtx.surroundingContext;

    const onCapture = circleState.callbacks && circleState.callbacks.onCapture;
    let res = null;
    if (typeof onCapture === "function") {
      if (rootEl) rootEl.style.visibility = "visible";
      renderContent();
      res = await Promise.resolve(onCapture(rect));
    } else {
      const cropRes = await new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({
            __webx: true,
            type: "circle:captureCrop",
            payload: {
              rect: {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                viewportWidth: window.innerWidth || 1,
                viewportHeight: window.innerHeight || 1,
                scrollX: window.scrollX || 0,
                scrollY: window.scrollY || 0,
              },
              dpr: window.devicePixelRatio || 1,
            },
          }, (reply) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              console.warn("[Webx :: Overlay] circle:captureCrop err:", chrome.runtime.lastError.message);
            }
            resolve(reply || null);
          });
        } catch (_e) {
          resolve(null);
        }
      });

      if (!circleState.active) return;
      if (cropRes && cropRes.cropDataUrl) circleState.cropDataUrl = cropRes.cropDataUrl;
      if (cropRes && cropRes.imageBase64) circleState.imageBase64 = cropRes.imageBase64;

      // Restore visibility immediately after capture
      if (rootEl) rootEl.style.visibility = "visible";
      renderContent();

      if (!circleState.imageBase64) {
        res = {
          ok: false,
          vision: {
            ok: false,
            title: "Capture Unavailable",
            summary: (cropRes && cropRes.error) || "Could not capture the selected region.",
            extracted_text: "",
            search_query: "",
            kind: "ui",
          },
        };
      } else {
        res = await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({
              __webx: true,
              type: "circle:followup",
              payload: {
                prompt: "",
                imageBase64: circleState.imageBase64,
                selectedText: circleState.selectedText,
                surroundingContext: circleState.surroundingContext,
              },
            }, (reply) => {
              if (chrome.runtime && chrome.runtime.lastError) {
                console.warn("[Webx :: Overlay] circle:vision err:", chrome.runtime.lastError.message);
              }
              resolve(reply || null);
            });
          } catch (_e) {
            resolve(null);
          }
        });
      }
    }

    if (!circleState.active) return;

    circleState.loading = false;
    circleState.phase = "result";
    if (res && res.cropDataUrl) circleState.cropDataUrl = res.cropDataUrl;
    if (res && res.imageBase64) circleState.imageBase64 = res.imageBase64;
    const rawVision = res && res.vision;
    let finalSummary = rawVision ? String(rawVision.summary || rawVision.error || "").trim() : "";
    if (!finalSummary || finalSummary === "Analyzed the selected region.") {
      finalSummary = selCtx.baselineSummary
        ? `Couldn't read this region. ${selCtx.baselineSummary}`
        : "Couldn't read this region.";
    }
    const finalQuery = (rawVision && rawVision.search_query) || selCtx.baselineQuery || "";
    circleState.vision = rawVision && typeof rawVision === "object"
      ? {
        ...rawVision,
        summary: finalSummary,
        search_query: finalQuery,
      }
      : {
        ok: false,
        title: selCtx.baselineQuery || "Couldn't read this region",
        summary: selCtx.baselineSummary
          ? `Couldn't read this region. ${selCtx.baselineSummary}`
          : ((res && res.error) || "Start local bridge & Ollama gemma3:4b for Circle to Search"),
        extracted_text: "",
        search_query: finalQuery,
        kind: "image",
      };
    renderContent();
    announce(`${circleState.vision.title || "Circle to Search"}. ${circleState.vision.summary || ""}`);
  }

  async function runCircleFollowUp(promptText) {
    const prompt = String(promptText || "").trim();
    if (!prompt || !circleState.active) return false;
    circleState.followUpDraft = prompt;
    circleState.loading = true;
    circleState.phase = "scanning";
    renderContent();

    const onFollowUp = circleState.callbacks && circleState.callbacks.onFollowUp;
    let res = null;
    if (typeof onFollowUp === "function") {
      res = await onFollowUp({
        prompt,
        imageBase64: circleState.imageBase64,
        cropRect: circleState.cropRect,
        pageUrl: location.href,
      });
    } else {
      res = await new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({
            __webx: true,
            type: "circle:followup",
            payload: {
              prompt,
              imageBase64: circleState.imageBase64,
              selectedText: circleState.selectedText,
              surroundingContext: circleState.surroundingContext,
            },
          }, (reply) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              console.warn("[Webx :: Overlay] circle:followup err:", chrome.runtime.lastError.message);
            }
            resolve(reply || null);
          });
        } catch (_e) {
          resolve(null);
        }
      });
    }
    if (!circleState.active) return false;
    circleState.loading = false;
    circleState.phase = "result";
    if (res && res.vision) {
      const v = res.vision;
      circleState.vision = {
        ...v,
        summary: String(v.summary || v.error || "Start local bridge & Ollama gemma3:4b for Circle to Search").trim(),
      };
      if (v.ok !== false) {
        circleState.followUpDraft = "";
      }
    } else {
      circleState.vision = {
        ok: false,
        title: "Local Vision Offline",
        summary: (res && res.error) || "Start local bridge & Ollama gemma3:4b for Circle to Search",
        extracted_text: "",
        search_query: "",
        kind: "ui",
      };
    }
    renderContent();
    announce(circleState.vision && circleState.vision.summary ? circleState.vision.summary : "Updated answer");
    return true;
  }

  function renderCircleSearchLayer() {
    if (!rootEl || !circleState.active) return;

    if (circleState.phase === "lasso") {
      const scrim = document.createElement("div");
      scrim.className = "circle-scrim";
      rootEl.appendChild(scrim);

      const hint = document.createElement("div");
      hint.className = "circle-hint-pill";
      hint.textContent = "Circle anything on screen · Esc to cancel";
      rootEl.appendChild(hint);

      const canvas = document.createElement("canvas");
      canvas.className = "circle-canvas";
      const dpr = window.devicePixelRatio || 1;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.scale(dpr, dpr);

      let drawing = false;
      function drawLasso() {
        if (!ctx) return;
        ctx.clearRect(0, 0, vw, vh);
        const pts = circleState.points;
        if (pts.length < 2) return;
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = 3.5;
        ctx.shadowColor = "rgba(13, 148, 98, 0.72)";
        ctx.shadowBlur = 12;
        const n = pts.length;
        for (let i = 1; i < n; i++) {
          const p0 = pts[i - 1];
          const p1 = pts[i];
          const midX = (p0.x + p1.x) / 2;
          const midY = (p0.y + p1.y) / 2;
          const alpha = 0.25 + 0.75 * (i / n);
          ctx.strokeStyle = `rgba(13, 148, 98, ${alpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
          ctx.stroke();
        }
        ctx.restore();
      }

      canvas.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        drawing = true;
        circleState.points = [{ x: e.clientX, y: e.clientY }];
        try { canvas.setPointerCapture(e.pointerId); } catch (_e) { }
        drawLasso();
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!drawing) return;
        circleState.points.push({ x: e.clientX, y: e.clientY });
        drawLasso();
      });
      const finishLasso = () => {
        if (!drawing) return;
        drawing = false;
        const rect = computeLassoRect(circleState.points);
        if (!rect) {
          circleState.points = [];
          if (ctx) ctx.clearRect(0, 0, vw, vh);
          return;
        }
        triggerCircleAnalysis(rect);
      };
      canvas.addEventListener("pointerup", finishLasso);
      canvas.addEventListener("pointercancel", finishLasso);
      rootEl.appendChild(canvas);
      return;
    }

    // "scanning" or "result": render spotlight cutout + target-lock frame + floating glass Search & Answer box
    const rect = circleState.cropRect;
    if (!rect) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    // 4 spotlight dimmers keeping the circled area bright
    const dims = [
      { left: 0, top: 0, width: vw, height: rect.y }, // top
      { left: 0, top: rect.y + rect.height, width: vw, height: Math.max(0, vh - (rect.y + rect.height)) }, // bottom
      { left: 0, top: rect.y, width: rect.x, height: rect.height }, // left
      { left: rect.x + rect.width, top: rect.y, width: Math.max(0, vw - (rect.x + rect.width)), height: rect.height }, // right
    ];
    for (const d of dims) {
      if (d.width <= 0 || d.height <= 0) continue;
      const dimEl = document.createElement("div");
      dimEl.className = "circle-spotlight-dim";
      dimEl.style.left = `${d.left}px`;
      dimEl.style.top = `${d.top}px`;
      dimEl.style.width = `${d.width}px`;
      dimEl.style.height = `${d.height}px`;
      rootEl.appendChild(dimEl);
    }

    // Target-lock crop frame + 4 corner brackets + shimmer scan sweep
    const frame = document.createElement("div");
    frame.className = `circle-crop-frame${circleState.loading ? "" : " is-locked"}`;
    frame.style.left = `${rect.x}px`;
    frame.style.top = `${rect.y}px`;
    frame.style.width = `${rect.width}px`;
    frame.style.height = `${rect.height}px`;

    for (const cls of ["circle-bracket-tl", "circle-bracket-tr", "circle-bracket-bl", "circle-bracket-br"]) {
      const br = document.createElement("span");
      br.className = `circle-bracket ${cls}`;
      frame.appendChild(br);
    }
    if (circleState.loading) {
      const sweep = document.createElement("div");
      sweep.className = "circle-scan-sweep";
      frame.appendChild(sweep);
    }
    rootEl.appendChild(frame);

    // Floating Glass Search & Answer Box (clamped inside viewport & away from right-edge side panel)
    const box = document.createElement("aside");
    box.className = "circle-answer-box circle-card";
    box.style.pointerEvents = "auto";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Webx Circle to Search");
    for (const evtName of ["keydown", "keyup", "keypress", "mousedown", "click"]) {
      box.addEventListener(evtName, (e) => {
        if (e.key === "Escape") return; // allow Esc to dismiss cleanly
        e.stopPropagation();
      });
    }
    const boxW = Math.min(400, vw - 24);
    const estBoxH = 230;
    const left = Math.max(12, Math.min(vw - boxW - 12, rect.x));
    const belowTop = rect.y + rect.height + 12;
    const aboveTop = rect.y - estBoxH - 12;
    const top = (belowTop + estBoxH <= vh - 12)
      ? belowTop
      : (aboveTop >= 12 ? aboveTop : Math.max(12, vh - estBoxH - 12));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;

    // Top search / follow-up bar
    const bar = document.createElement("div");
    bar.className = "circle-bar";

    const thumb = document.createElement("img");
    thumb.className = "circle-thumb";
    thumb.alt = "Circled selection thumbnail";
    if (circleState.cropDataUrl) {
      thumb.src = circleState.cropDataUrl;
    }
    bar.appendChild(thumb);

    const input = document.createElement("input");
    input.type = "text";
    input.className = "circle-input";
    input.style.pointerEvents = "auto";
    input.placeholder = "Ask a follow-up or search this…";
    input.setAttribute("aria-label", "Ask a follow-up or search this");
    if (circleState.followUpDraft) input.value = circleState.followUpDraft;
    input.addEventListener("input", () => {
      circleState.followUpDraft = input.value;
    });
    input.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      input.focus();
    });
    input.addEventListener("click", (e) => {
      e.stopPropagation();
      input.focus();
    });
    bar.appendChild(input);

    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "circle-send-btn";
    sendBtn.style.pointerEvents = "auto";
    sendBtn.setAttribute("aria-label", "Ask follow-up");
    sendBtn.textContent = "→";
    const submitFollowUp = () => {
      const val = input.value.trim();
      if (val) runCircleFollowUp(val);
    };
    sendBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      submitFollowUp();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return;
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        submitFollowUp();
      }
    });
    bar.appendChild(sendBtn);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "circle-close-btn";
    closeBtn.style.pointerEvents = "auto";
    closeBtn.setAttribute("aria-label", "Close Circle to Search");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      destroy();
    });
    bar.appendChild(closeBtn);
    box.appendChild(bar);

    // Answer body
    const body = document.createElement("div");
    body.className = "circle-body";

    if (circleState.loading) {
      const loadRow = document.createElement("div");
      loadRow.className = "circle-loading-row";
      const spinner = document.createElement("span");
      spinner.className = "circle-spinner";
      spinner.setAttribute("aria-hidden", "true");
      const statusEl = document.createElement("div");
      statusEl.className = "circle-title";
      statusEl.textContent = "Analyzing image…";
      loadRow.appendChild(spinner);
      loadRow.appendChild(statusEl);
      body.appendChild(loadRow);
      const sk1 = document.createElement("div");
      sk1.className = "circle-skeleton-line";
      sk1.style.width = "88%";
      const sk2 = document.createElement("div");
      sk2.className = "circle-skeleton-line";
      sk2.style.width = "64%";
      body.appendChild(sk1);
      body.appendChild(sk2);
    } else if (circleState.vision) {
      const v = circleState.vision;
      const meta = document.createElement("div");
      meta.className = "circle-meta";
      const kindPill = document.createElement("span");
      kindPill.className = "circle-kind-pill";
      kindPill.textContent = formatKindBadge(v.kind);
      const titleEl = document.createElement("h3");
      titleEl.className = "circle-title";
      titleEl.textContent = v.title || "Selection";
      meta.appendChild(kindPill);
      meta.appendChild(titleEl);
      body.appendChild(meta);

      const summaryEl = document.createElement("p");
      summaryEl.className = "circle-summary";
      summaryEl.textContent = v.summary || v.error || "No response from local vision.";
      body.appendChild(summaryEl);

      // Action pills row (all >= 44px height)
      const actions = document.createElement("div");
      actions.className = "circle-actions";

      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "circle-action-btn circle-act-speak";
      speakBtn.textContent = "🔊 Read aloud";
      if (circleState.speaking) {
        const eq = document.createElement("span");
        eq.className = "circle-eq";
        for (let i = 0; i < 3; i++) {
          const b = document.createElement("span");
          b.className = "circle-eq-bar";
          eq.appendChild(b);
        }
        speakBtn.appendChild(eq);
      }
      speakBtn.addEventListener("click", () => {
        const spoken = [v.title, v.summary].filter(Boolean).join(". ");
        if (!spoken) return;
        circleState.speaking = true;
        renderContent();
        const effLang = (window.__webxI18n && typeof window.__webxI18n.getLang === "function")
          ? window.__webxI18n.getLang()
          : (ambientState.lang || "en");
        try {
          chrome.runtime.sendMessage({ __webx: true, type: "voice:speak", payload: { text: spoken, voice: "Juno", lang: effLang } }, () => {
            setTimeout(() => {
              if (circleState.active) {
                circleState.speaking = false;
                renderContent();
              }
            }, 2200);
          });
        } catch (_e) { }
      });
      actions.appendChild(speakBtn);

      const isGenericQuery = (q) => /^(?:pin|image|photo|picture|thumbnail|avatar|icon|logo|graphic|untitled|visual selection|no selection|no vision model|vision error|couldn't read this region)$/i.test(String(q || "").trim());
      const searchTarget = (!isGenericQuery(v.search_query) ? String(v.search_query || "").trim() : "")
        || String(v.extracted_text || "").trim().slice(0, 80)
        || (!isGenericQuery(v.title) ? String(v.title || "").trim() : "");
      if (searchTarget) {
        const searchBtn = document.createElement("button");
        searchBtn.type = "button";
        searchBtn.className = "circle-action-btn circle-action-btn-primary circle-act-compare";
        searchBtn.textContent = "Search this";
        searchBtn.addEventListener("click", () => {
          try {
            chrome.runtime.sendMessage({ __webx: true, type: "circle:webSearch", payload: { query: searchTarget } });
          } catch (_e) { }
        });
        actions.appendChild(searchBtn);
      }

      const veBtn = document.createElement("button");
      veBtn.type = "button";
      veBtn.className = "circle-action-btn circle-act-visual-explain";
      veBtn.textContent = "Visual Explain";
      veBtn.addEventListener("click", () => {
        const topic = v.title || v.extracted_text || v.search_query || "Concept";
        try {
          chrome.runtime.sendMessage({
            __webx: true,
            type: "explainer:open",
            payload: { topic, context: v.summary || "", openWorkspace: true },
          });
        } catch (_e) { }
      });
      actions.appendChild(veBtn);

      if (v.extracted_text) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "circle-action-btn circle-act-copy";
        copyBtn.textContent = "Copy text";
        copyBtn.addEventListener("click", () => {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard.writeText(v.extracted_text).catch(() => { });
          }
          copyBtn.textContent = "Copied ✓";
        });
        actions.appendChild(copyBtn);
      }

      const againBtn = document.createElement("button");
      againBtn.type = "button";
      againBtn.className = "circle-action-btn circle-act-again";
      againBtn.textContent = "Circle again";
      againBtn.addEventListener("click", () => {
        window.__webxOverlay.startCircleSearch(circleState.callbacks || {});
      });
      actions.appendChild(againBtn);

      body.appendChild(actions);
    }

    box.appendChild(body);
    rootEl.appendChild(box);
  }

  function render(data) {
    const isSuperpower = Boolean(data && (data.trapBadges || data.filledHighlights || data.healedHighlights || data.evidenceHighlights || data.explainTooltip || data.circleSearch));
    if (isSensitiveField(document.activeElement) || (!isSuperpower && /login|signin|checkout|payment/i.test(location.href))) {
      return;
    }
    hiddenByUser = false;
    currentData = data || {};
    lastRenderedData = currentData;
    const firstTime = !host || !host.isConnected;
    ensureHost();
    if (rootEl) rootEl.style.display = "block";
    if (firstTime) attachObservers();
    renderContent();
    announce(currentData.reason || currentData.rankLabel || "Webx comparison overlay ready");
  }

  function destroy() {
    observersAttached = false;
    circleState.active = false;
    circleState.phase = "idle";
    circleState.loading = false;
    circleState.speaking = false;
    if (rafId) cancelAnimationFrame(rafId);
    if (mutTimer) clearTimeout(mutTimer);
    if (mutObs) { mutObs.disconnect(); mutObs = null; }
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("focusin", onFocusIn, true);
    window.removeEventListener("blur", onWindowBlur, true);
    window.removeEventListener("scroll", scheduleGeometrySync, true);
    window.removeEventListener("resize", scheduleGeometrySync);
    if (host) {
      try { if (typeof host.hidePopover === "function") host.hidePopover(); } catch (_e) { }
      host.remove();
      host = null;
      shadow = null;
      rootEl = null;
      liveEl = null;
      ambientEl = null;
      selEl = null;
      voiceHudEl = null;
      voiceAuraEl = null;
    }
    if (voiceBlob) {
      try { voiceBlob.stop(); } catch (_e) { }
      voiceBlob = null;
    }
    voiceHudState = { state: "idle", transcript: "", level: 0 };
    if (ambientState.recognition) {
      try { ambientState.recognition.stop(); } catch (_e) { }
      ambientState.recognition = null;
    }
    ambientState.listening = false;
    currentData = null;
  }

  window.__webxOverlay = {
    render,
    restore,
    toggle,
    destroy,
    renderSpotlightGuide: ({ stepIndex = 0, totalSteps = 1, label = "", element = null, healed = false } = {}) => {
      if (!element || !element.getBoundingClientRect) return false;
      render({
        reason: `Guided Spotlight · Step ${stepIndex + 1} of ${totalSteps}`,
        highlights: [{
          element,
          label: `Step ${stepIndex + 1}/${totalSteps}: ${label}${healed ? " (Healed)" : ""}`,
        }],
      });
      return true;
    },
    getHostAttr: () => HOST_ATTR,
    isMounted: () => Boolean(host && host.isConnected),
    isHidden: () => hiddenByUser,
    getLastAnnouncement: () => (liveEl ? liveEl.textContent || "" : ""),
    getBadgeBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".card-badge-wrap")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    getFocusableCount: () => (rootEl ? rootEl.querySelectorAll("button, input, [tabindex]").length : 0),
    setFocusMode: (enabled, mainEl) => {
      const nextData = Object.assign({}, currentData || {}, {
        focusMode: Boolean(enabled),
        focusMainElement: mainEl || (currentData && currentData.focusMainElement) || null,
      });
      if (enabled && (!host || !host.isConnected)) {
        render(nextData);
      } else {
        currentData = nextData;
        lastRenderedData = currentData;
        if (host && host.isConnected) renderContent();
      }
      return Boolean(enabled);
    },
    isFocusModeActive: () => Boolean(host && host.isConnected && !hiddenByUser && currentData && currentData.focusMode),
    getEvidenceBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".evidence-box")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    getTrapBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".trap-badge-wrap")).map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent || "", left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        })
        : [],
    getFilledBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".filled-box")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    setExplainTooltip: (tip) => {
      const nextData = Object.assign({}, currentData || {}, { explainTooltip: tip || null });
      if (tip && (!host || !host.isConnected)) {
        render(nextData);
      } else {
        currentData = nextData;
        lastRenderedData = currentData;
        if (host && host.isConnected) renderContent();
      }
      if (tip) {
        announce([tip.typeLabel, tip.line1, tip.line2].filter(Boolean).join(". "));
      }
      return Boolean(tip);
    },
    clearExplainTooltip: () => {
      if (!currentData || !currentData.explainTooltip) return false;
      currentData = Object.assign({}, currentData, { explainTooltip: null });
      lastRenderedData = currentData;
      if (host && host.isConnected) renderContent();
      return true;
    },
    getExplainTooltip: () => {
      if (!rootEl) return null;
      const card = rootEl.querySelector(".explain-card");
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return {
        text: card.textContent || "",
        line1: (card.querySelector(".explain-line1") || {}).textContent || "",
        line2: (card.querySelector(".explain-line2") || {}).textContent || "",
        badges: Array.from(card.querySelectorAll(".explain-badge")).map((b) => b.textContent || ""),
        hasCleanLinkButton: Boolean(card.querySelector(".explain-copy-btn")),
        hasSpeakButton: Boolean(card.querySelector(".explain-speak-btn")),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    },
    clickExplainSpeak: () => {
      if (!rootEl) return false;
      const btn = rootEl.querySelector(".explain-speak-btn");
      if (!btn) return false;
      btn.click();
      return true;
    },
    getDraftBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".draft-badge-wrap")).map((el) => el.textContent || "")
        : [],
    getHealedBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".healed-badge-wrap")).map((el) => el.textContent || "")
        : [],
    renderTableViewer: (tableData) => {
      if (!tableData) return false;
      render({ tableViewer: tableData, reason: `Table Ripper (${tableData.rowCount || (tableData.rows ? tableData.rows.length : 0)} rows)` });
      return true;
    },
    getTableViewer: () => {
      if (!rootEl) return null;
      const tv = rootEl.querySelector(".table-viewer-tray");
      if (!tv) return null;
      return {
        title: (tv.querySelector(".tray-head span") || {}).textContent || "",
        headers: Array.from(tv.querySelectorAll("thead th")).map((th) => th.textContent || ""),
        rowCount: tv.querySelectorAll("tbody tr").length,
      };
    },
    startCircleSearch: (opts = {}) => {
      circleState = {
        active: true,
        phase: "lasso",
        points: [],
        cropRect: null,
        cropDataUrl: "",
        imageBase64: "",
        vision: null,
        loading: false,
        speaking: false,
        callbacks: opts || {},
      };
      render({ circleSearch: true, reason: "Circle anything on screen · Esc to cancel" });
      return true;
    },
    getCircleSearchState: () => {
      const hasCanvas = Boolean(rootEl && rootEl.querySelector(".circle-canvas"));
      const hasSpotlight = Boolean(rootEl && rootEl.querySelector(".circle-spotlight-dim"));
      const hasBrackets = rootEl ? rootEl.querySelectorAll(".circle-bracket").length : 0;
      const box = rootEl ? rootEl.querySelector(".circle-answer-box") : null;
      const thumb = box ? box.querySelector(".circle-thumb") : null;
      return {
        active: circleState.active,
        phase: circleState.phase,
        cropRect: circleState.cropRect,
        hasCanvas,
        hasSpotlight,
        bracketCount: hasBrackets,
        hasAnswerBox: Boolean(box),
        hasThumbnail: Boolean(thumb && thumb.getAttribute("src")),
        loading: circleState.loading,
        title: circleState.vision ? circleState.vision.title : "",
        summary: circleState.vision ? circleState.vision.summary : "",
        kind: circleState.vision ? circleState.vision.kind : "",
        searchQuery: circleState.vision ? circleState.vision.search_query : "",
        extractedText: circleState.vision ? circleState.vision.extracted_text : "",
      };
    },
    submitCircleFollowUp: (prompt) => {
      if (!circleState.active) return false;
      const input = rootEl ? rootEl.querySelector(".circle-input") : null;
      if (input) input.value = String(prompt || "");
      runCircleFollowUp(prompt);
      return true;
    },
    typeAndSubmitCircleFollowUp: (opts = {}) => {
      if (!circleState.active || !rootEl) return false;
      const input = rootEl.querySelector(".circle-input");
      const sendBtn = rootEl.querySelector(".circle-send-btn");
      if (!input || !sendBtn) return false;
      input.focus();
      input.value = String((opts && opts.prompt) || "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (opts && opts.method === "click") {
        sendBtn.click();
      } else {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      }
      return true;
    },
    clickCircleAction: (name) => {
      if (!rootEl) return false;
      const map = {
        speak: ".circle-act-speak",
        compare: ".circle-act-compare",
        copy: ".circle-act-copy",
        again: ".circle-act-again",
        close: ".circle-close-btn",
      };
      const btn = rootEl.querySelector(map[name] || "");
      if (!btn) return false;
      btn.click();
      return true;
    },

    /* ── Ambient On-Page Intelligence HUD (Closed Shadow DOM, dom_untouched) ── */
    renderAmbientHud: (ctx) => {
      if (!ctx || !ctx.kind) return false;
      ensureHost();
      attachObservers();
      hiddenByUser = false;
      ambientState.ctx = ctx;

      const kind = String(ctx.kind || "idle");
      const trapCount = Number(ctx.trap_count || 0);
      const priceCount = Number(ctx.price_count || 0);
      const readMins = Number(ctx.read_mins || Math.max(1, Math.round(Number(ctx.word_count || 0) / 220)));
      const openTabs = Number(ctx.open_tab_count || 0);

      const i18n = window.__webxI18n;
      const tr = (k, p) => (i18n && typeof i18n.t === "function" ? i18n.t(k, p) : k);

      const commentCount = Number(ctx.comment_count || 0);
      let obsText = "Webx ready";
      let chips = [];
      if (kind === "checkout_traps" || kind === "checkout_form" || trapCount > 0) {
        obsText = trapCount > 0
          ? `${trapCount} trap${trapCount === 1 ? "" : "s"} found · Form ready`
          : "Form detected · Ready to guide";
        chips = [
          { label: "Disarm Traps", intent: "disarm_traps", primary: true },
          { label: "Guide Form", intent: "guide_form", primary: false },
        ];
        ambientState.collapsed = false;
      } else if (kind === "video_lecture") {
        obsText = ctx.has_captions ? "Video detected · Captions ready" : "Video detected";
        chips = [
          { label: "Explain in 3m", intent: "explain_page_3m", primary: true },
          { label: "Chapters", intent: "video_chapters", primary: false },
        ];
        ambientState.collapsed = false;
      } else if (kind === "shopping_prices" || kind === "shopping" || priceCount >= 2) {
        obsText = `${priceCount} prices found`;
        chips = [
          { label: "Price Audit", intent: "unit_price", primary: true },
          { label: tr("compare_tabs") === "compare_tabs" ? "Compare Tabs" : tr("compare_tabs"), intent: "compare_tabs", primary: false },
        ];
        ambientState.collapsed = false;
      } else if (kind === "dense_article" || kind === "article") {
        obsText = tr("min_read", { n: readMins }).replace("min_read", `~${readMins} min read`);
        chips = [
          { label: tr("explain") === "explain" ? "Explain" : tr("explain"), intent: "explain_page", primary: true, i18nKey: "explain" },
          { label: tr("comfort_lens") === "comfort_lens" ? "Comfort Lens" : tr("comfort_lens"), intent: "comfort_lens", primary: false, i18nKey: "comfort_lens" },
        ];
        ambientState.collapsed = false;
      } else if (kind === "tab_chaos" || openTabs >= 6) {
        obsText = `${openTabs} tabs open`;
        chips = [
          { label: "Organize Tabs", intent: "organize_tabs", primary: true },
          { label: "Hibernate", intent: "hibernate_tabs", primary: false },
        ];
        ambientState.collapsed = false;
      } else {
        obsText = commentCount >= 3 ? `${commentCount} comments detected` : "Ready to research";
        chips = [
          { label: "Deep Research", intent: "deep_research", primary: true },
          { label: commentCount >= 1 ? `Comment Review (${commentCount})` : "Page Brief", intent: commentCount >= 1 ? "comment_review" : "explain_page", primary: false },
        ];
        ambientState.collapsed = false;
      }

      if (commentCount >= 3 && !chips.some((c) => c.intent === "comment_review")) {
        chips.push({ label: `Comment Review (${commentCount})`, intent: "comment_review", primary: false });
        ambientState.collapsed = false;
      }

      if (!ambientEl) {
        ambientEl = document.createElement("div");
        ambientEl.className = "ambient-hud";
        shadow.appendChild(ambientEl);
      }
      ambientEl.style.display = "block";
      ambientEl.textContent = "";

      const renderCollapsedOrb = () => {
        ambientState.collapsed = true;
        ambientEl.textContent = "";
        const orb = document.createElement("button");
        orb.type = "button";
        orb.className = "ambient-orb";
        orb.setAttribute("aria-label", "Open Webx Ambient Assistant");
        orb.textContent = "W";
        orb.addEventListener("click", () => {
          ambientState.collapsed = false;
          window.__webxOverlay.renderAmbientHud(ambientState.ctx || { kind: "idle" });
        });
        ambientEl.appendChild(orb);
      };

      if (ambientState.collapsed) {
        renderCollapsedOrb();
        return true;
      }

      const pill = document.createElement("div");
      pill.className = "ambient-pill";
      pill.setAttribute("role", "region");
      pill.setAttribute("aria-label", "Webx Ambient Suggestion");

      const topRow = document.createElement("div");
      topRow.className = "ambient-top";

      const dot = document.createElement("span");
      dot.className = "ambient-dot";
      dot.setAttribute("aria-hidden", "true");

      const obs = document.createElement("span");
      obs.className = "ambient-obs";
      obs.textContent = obsText;

      const i18nApi = window.__webxI18n;
      if (!ambientState.lang) {
        ambientState.lang = (i18nApi && typeof i18nApi.getLang === "function") ? i18nApi.getLang() : "en";
      }
      const langWrap = document.createElement("div");
      langWrap.style.position = "relative";
      langWrap.style.display = "inline-flex";
      const langBtn = document.createElement("button");
      langBtn.type = "button";
      langBtn.className = "ambient-collapse-btn";
      langBtn.style.width = "auto";
      langBtn.style.padding = "0 8px";
      langBtn.style.fontSize = "11px";
      langBtn.style.fontWeight = "700";
      langBtn.setAttribute("aria-haspopup", "listbox");
      langBtn.setAttribute("aria-expanded", "false");
      langBtn.setAttribute("aria-label", "Select language");

      const langMenu = document.createElement("div");
      langMenu.hidden = true;
      langMenu.setAttribute("role", "listbox");
      Object.assign(langMenu.style, {
        position: "absolute",
        top: "calc(100% + 6px)",
        right: "0",
        minWidth: "140px",
        background: "rgba(15, 23, 42, 0.96)",
        border: "1px solid rgba(148, 163, 184, 0.28)",
        borderRadius: "10px",
        padding: "4px",
        display: "none",
        flexDirection: "column",
        gap: "2px",
        zIndex: "2147483647",
        boxShadow: "0 12px 28px rgba(2, 6, 23, 0.45)",
      });

      const langList = (i18nApi && Array.isArray(i18nApi.LANGUAGES))
        ? i18nApi.LANGUAGES
        : [
          { code: "en", name: "English", badge: "EN" },
          { code: "kn", name: "ಕನ್ನಡ", badge: "ಕನ್ನಡ" },
          { code: "hi", name: "हिन्दी", badge: "हिन्दी" },
          { code: "ta", name: "தமிழ்", badge: "தமிழ்" },
          { code: "te", name: "తెలుగు", badge: "తెలుగు" },
          { code: "ml", name: "മലയാളം", badge: "മലയാളം" },
          { code: "mr", name: "मराठी", badge: "मराठी" },
          { code: "bn", name: "বাংলা", badge: "বাংলা" },
        ];

      const syncLangBtn = () => {
        const meta = langList.find((l) => l.code === ambientState.lang) || langList[0];
        langBtn.textContent = `${meta.badge} ▾`;
        langBtn.title = `Language: ${meta.name}`;
      };
      syncLangBtn();

      for (const item of langList) {
        const opt = document.createElement("button");
        opt.type = "button";
        opt.setAttribute("role", "option");
        opt.textContent = item.name;
        Object.assign(opt.style, {
          textAlign: "left",
          background: item.code === ambientState.lang ? "rgba(16, 185, 129, 0.24)" : "transparent",
          color: "#F8FAFC",
          border: "none",
          borderRadius: "7px",
          padding: "6px 10px",
          fontSize: "12px",
          fontWeight: item.code === ambientState.lang ? "700" : "500",
          cursor: "pointer",
        });
        opt.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ambientState.lang = item.code;
          langMenu.hidden = true;
          langMenu.style.display = "none";
          langBtn.setAttribute("aria-expanded", "false");
          syncLangBtn();
          stopAllOverlayAudio();
          chrome.runtime.sendMessage({ __webx: true, type: "voice:stopAll" }).catch(() => { });
          if (i18nApi && typeof i18nApi.setLang === "function") {
            i18nApi.setLang(item.code);
          } else if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({ webx_lang: item.code }).catch(() => { });
          }
          window.__webxOverlay.renderAmbientHud(ambientState.ctx || { kind: "idle" });
        });
        langMenu.appendChild(opt);
      }

      langBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const open = langMenu.hidden;
        langMenu.hidden = !open;
        langMenu.style.display = open ? "flex" : "none";
        langBtn.setAttribute("aria-expanded", String(open));
      });
      langWrap.appendChild(langBtn);
      langWrap.appendChild(langMenu);

      if (!window.__webxOverlayI18nBound && i18nApi && typeof i18nApi.onChange === "function") {
        window.__webxOverlayI18nBound = true;
        i18nApi.onChange((nextCode) => {
          if (ambientState.lang !== nextCode) {
            ambientState.lang = nextCode;
            if (ambientEl && ambientEl.isConnected && !ambientState.collapsed) {
              window.__webxOverlay.renderAmbientHud(ambientState.ctx || { kind: "idle" });
            }
          }
        });
      }

      const collapseBtn = document.createElement("button");
      collapseBtn.type = "button";
      collapseBtn.className = "ambient-collapse-btn";
      collapseBtn.setAttribute("aria-label", "Collapse Webx pill");
      collapseBtn.textContent = "×";
      collapseBtn.addEventListener("click", renderCollapsedOrb);

      topRow.appendChild(dot);
      topRow.appendChild(obs);
      topRow.appendChild(langWrap);
      topRow.appendChild(collapseBtn);
      pill.appendChild(topRow);

      const progWrap = document.createElement("div");
      progWrap.className = "ambient-progress-wrap";
      progWrap.hidden = true;
      const progLabel = document.createElement("span");
      progLabel.className = "ambient-progress-label";
      const progTrack = document.createElement("div");
      progTrack.className = "ambient-progress-track";
      const progFill = document.createElement("div");
      progFill.className = "ambient-progress-fill";
      progTrack.appendChild(progFill);
      progWrap.appendChild(progLabel);
      progWrap.appendChild(progTrack);

      const captionEl = document.createElement("div");
      captionEl.className = "ambient-caption";
      captionEl.hidden = true;

      const setProgress = (pct, label, caption) => {
        progWrap.hidden = false;
        progLabel.textContent = label;
        progFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (caption) {
          captionEl.hidden = false;
          captionEl.textContent = caption;
        }
      };

      const stopAllOverlayAudio = () => {
        ambientState.turnSeq = (ambientState.turnSeq || 0) + 1;
        ambientState.ttsQueue = [];
        ambientState.intentRunning = false;
        if (ambientState.ttsAbortController) {
          try { ambientState.ttsAbortController.abort(); } catch (_e) { }
          ambientState.ttsAbortController = null;
        }
        if (ambientState.currentAudio) {
          try {
            ambientState.currentAudio.pause();
            ambientState.currentAudio.removeAttribute("src");
            ambientState.currentAudio.load();
          } catch (_e) { }
          ambientState.currentAudio = null;
        }
        try {
          if ("speechSynthesis" in window) window.speechSynthesis.cancel();
        } catch (_e) { }
      };
      window.__webxStopOverlayAudio = stopAllOverlayAudio;

      const runIntent = async (intent, label, btnRef = null) => {
        if (ambientState.intentRunning && (intent === "explain_page" || intent === "explain_page_3m")) {
          stopAllOverlayAudio();
          chrome.runtime.sendMessage({ __webx: true, type: "voice:stopAll" }).catch(() => { });
          setProgress(100, "Stopped.", "");
          if (btnRef) btnRef.textContent = label;
          return;
        }
        stopAllOverlayAudio();
        const mySeq = ambientState.turnSeq;
        const effLang = (window.__webxI18n && typeof window.__webxI18n.getLang === "function")
          ? window.__webxI18n.getLang()
          : (ambientState.lang || "en");
        ambientState.intentRunning = true;
        if (btnRef && (intent === "explain_page" || intent === "explain_page_3m")) {
          btnRef.textContent = (window.__webxI18n && window.__webxI18n.t("speaking_stop")) || "Speaking… (Stop)";
        }
        // Unlock audio immediately inside user click gesture so Brave autoplay never blocks playback
        try {
          const u = new Audio();
          u.muted = true;
          u.play().catch(() => { });
        } catch (_e) { }
        setProgress(25, `25% · ${label}…`);
        try {
          const res = await new Promise((resolve) => {
            chrome.runtime.sendMessage(
              {
                __webx: true,
                type: "ambient:runSuggestion",
                payload: { intent, context_kind: kind, url: location.href, title: document.title, lang: effLang },
              },
              (reply) => resolve(reply || { ok: true, summary: `✓ ${label} done` })
            );
          });
          if (mySeq !== ambientState.turnSeq) return;
          if (res && res.ok === false) {
            setProgress(100, res.error || "Action blocked", "");
          } else {
            const doneText = (res && (res.summary || res.action_pill)) || `✓ ${label} done`;
            const spoken = (res && res.spoken_reply) || "";
            setProgress(100, `100% · ${doneText}`, spoken);
            if (spoken) {
              chrome.runtime.sendMessage(
                { __webx: true, type: "voice:speak", payload: { text: spoken, voice: "Juno", lang: effLang } },
                (ttsRes) => {
                  if (mySeq !== ambientState.turnSeq) return;
                  if (ttsRes && (ttsRes.playedOffscreen || ttsRes.cancelled)) return;
                  if (ttsRes && ttsRes.ok && ttsRes.audioBase64) {
                    try {
                      const audio = new Audio(`data:${ttsRes.mimeType || "audio/wav"};base64,${ttsRes.audioBase64}`);
                      audio.playbackRate = ttsRes.mimeType === "audio/mpeg" ? (effLang !== "en" ? 1.12 : 1.0) : 1.14;
                      ambientState.currentAudio = audio;
                      audio.addEventListener("ended", () => {
                        ambientState.intentRunning = false;
                        if (btnRef) btnRef.textContent = label;
                      }, { once: true });
                      audio.play().catch((err) => console.warn("[Webx] Audio playback fallback:", err));
                      return;
                    } catch (err) {
                      console.warn("[Webx] Base64 audio error:", err);
                    }
                  }
                  if (!ttsRes || (!ttsRes.ok && !ttsRes.playedOffscreen && !ttsRes.cancelled)) {
                    if ("speechSynthesis" in window && mySeq === ambientState.turnSeq) {
                      try {
                        window.speechSynthesis.cancel();
                        const u = new SpeechSynthesisUtterance(spoken);
                        u.lang = (window.__webxI18n && typeof window.__webxI18n.bcp47For === "function")
                          ? window.__webxI18n.bcp47For(effLang)
                          : (effLang === "kn" ? "kn-IN" : "en-US");
                        u.rate = 1.18;
                        u.onend = () => {
                          ambientState.intentRunning = false;
                          if (btnRef) btnRef.textContent = label;
                        };
                        window.speechSynthesis.speak(u);
                      } catch (err) {
                        console.warn("[Webx] speechSynthesis fallback error:", err);
                      }
                    }
                  }
                }
              );
            } else {
              ambientState.intentRunning = false;
              if (btnRef) btnRef.textContent = label;
            }
          }
        } catch (_e) {
          ambientState.intentRunning = false;
          if (btnRef) btnRef.textContent = label;
          setProgress(100, "100% · Done ✓", "");
        }
      };

      const actionsRow = document.createElement("div");
      actionsRow.className = "ambient-actions";

      for (const c of chips.slice(0, 2)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = c.primary ? "ambient-chip primary" : "ambient-chip";
        btn.textContent = c.label;
        btn.addEventListener("click", () => runIntent(c.intent, c.label, btn));
        actionsRow.appendChild(btn);
      }

      const xrayBtn = document.createElement("button");
      xrayBtn.type = "button";
      xrayBtn.className = "ambient-chip";
      xrayBtn.textContent = tr("xray") === "xray" ? "X-Ray" : tr("xray");
      xrayBtn.addEventListener("click", () => {
        if (window.__webxOverlay && typeof window.__webxOverlay.runXrayLens === "function") {
          window.__webxOverlay.runXrayLens();
        }
      });
      actionsRow.appendChild(xrayBtn);

      const micBtn = document.createElement("button");
      micBtn.type = "button";
      micBtn.className = "ambient-mic-btn";
      micBtn.setAttribute("aria-label", "Speak to Webx");
      micBtn.setAttribute("data-listening", String(ambientState.listening));
      micBtn.textContent = "🎙️";
      micBtn.addEventListener("click", () => {
        window.__webxOverlay.toggleAmbientVoice(setProgress, micBtn);
      });
      actionsRow.appendChild(micBtn);

      pill.appendChild(actionsRow);
      pill.appendChild(progWrap);
      pill.appendChild(captionEl);
      ambientEl.appendChild(pill);
      return true;
    },

    renderContextBadge: (ctx) => window.__webxOverlay.renderAmbientHud(ctx),

    collapseAmbientHud: () => {
      if (!ambientEl) return false;
      ambientState.collapsed = true;
      window.__webxOverlay.renderAmbientHud(ambientState.ctx || { kind: "idle" });
      return true;
    },

    toggleAmbientVoice: (progressCb, micBtnRef) => {
      ensureHost();
      if (!ambientEl || ambientState.collapsed || !ambientEl.querySelector(".ambient-progress-label")) {
        ambientState.collapsed = false;
        const baseCtx = ambientState.ctx && ambientState.ctx.kind !== "idle"
          ? ambientState.ctx
          : { ...(ambientState.ctx || {}), kind: "dense_article" };
        window.__webxOverlay.renderAmbientHud(baseCtx);
      }
      const setProg = progressCb || ((pct, label, cap) => {
        const lbl = ambientEl && ambientEl.querySelector(".ambient-progress-label");
        const wrap = ambientEl && ambientEl.querySelector(".ambient-progress-wrap");
        const fill = ambientEl && ambientEl.querySelector(".ambient-progress-fill");
        const capEl = ambientEl && ambientEl.querySelector(".ambient-caption");
        if (wrap) wrap.hidden = false;
        if (lbl) lbl.textContent = label;
        if (fill) fill.style.width = `${pct}%`;
        if (capEl && cap) { capEl.hidden = false; capEl.textContent = cap; }
      });

      // Interrupt any active speech immediately when user presses the voice button / Shift+PageUp
      const wasActive = Boolean(
        ambientState.listening ||
        voiceHudState.state === "speaking" ||
        voiceHudState.state === "thinking" ||
        (typeof speechSynthesis !== "undefined" && speechSynthesis.speaking)
      );
      try {
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      } catch (_e) { }
      chrome.runtime.sendMessage({ __webx: true, type: "voice:stopAll" }).catch(() => { });
      if (ambientState.currentAudio) {
        try {
          ambientState.currentAudio.pause();
          ambientState.currentAudio.currentTime = 0;
        } catch (_e) { }
        ambientState.currentAudio = null;
      }

      const activeMic = micBtnRef || (ambientEl && ambientEl.querySelector(".ambient-mic-btn"));

      // If already recording via MediaRecorder -> stop now & transcribe immediately
      if (ambientState.listening && ambientState.mediaRecorder && ambientState.mediaRecorder.state === "recording") {
        window.__webxOverlay.renderVoiceHud({ state: "thinking", transcript: "Processing…", bargeIn: true });
        try { ambientState.mediaRecorder.stop(); } catch (_e) { }
        return true;
      }
      if (ambientState.listening && ambientState.recognition) {
        try { ambientState.recognition.stop(); } catch (_e) { }
        ambientState.listening = false;
        if (activeMic) activeMic.setAttribute("data-listening", "false");
        window.__webxOverlay.renderVoiceHud({ state: "idle" });
        setProg(100, "Voice paused");
        return false;
      }

      // Immediately show sleek listening pill (with barge-in flash if interrupting)
      window.__webxOverlay.renderVoiceHud({ state: "listening", transcript: "Listening…", bargeIn: wasActive });

      const executeSpoken = (utt) => {
        if (!utt) {
          window.__webxOverlay.renderVoiceHud({ state: "idle" });
          setProg(100, "No speech detected — tap 🎙️ or Shift+PgUp to try again");
          return;
        }
        const mySeq = ++ambientState.turnSeq;
        window.__webxOverlay.renderVoiceHud({ state: "thinking", transcript: `“${utt}”` });
        setProg(70, `Running: “${utt}”`);
        chrome.runtime.sendMessage(
          { __webx: true, type: "voice:execute", payload: { utterance: utt, history: ambientState.history.slice(-6) } },
          (res) => {
            if (mySeq !== ambientState.turnSeq) return;
            const pill = (res && res.action_pill) || "✓ Done";
            const spoken = (res && res.spoken_reply) || "";
            ambientState.history = [
              ...ambientState.history,
              { role: "user", text: utt },
              {
                role: "assistant",
                text: spoken,
                action: res && res.action ? res.action : undefined,
                suggested_action: res && res.suggested_action ? res.suggested_action : undefined,
              },
            ].slice(-6);
            setProg(100, `100% · ${pill}`, spoken);
            if (!spoken) {
              window.__webxOverlay.renderVoiceHud({ state: "idle" });
              return;
            }
            window.__webxOverlay.renderVoiceHud({ state: "speaking", transcript: pill });
            chrome.runtime.sendMessage(
              { __webx: true, type: "voice:speak", payload: { text: spoken, voice: "Juno" } },
              (ttsRes) => {
                if (mySeq !== ambientState.turnSeq) return;
                if (ttsRes && ttsRes.playedOffscreen) {
                  return;
                }
                if (ttsRes && ttsRes.ok && ttsRes.audioBase64) {
                  try {
                    const audio = new Audio(`data:${ttsRes.mimeType || "audio/wav"};base64,${ttsRes.audioBase64}`);
                    audio.playbackRate = ttsRes.mimeType === "audio/mpeg" ? 1.0 : 1.14;
                    ambientState.currentAudio = audio;
                    audio.addEventListener("ended", () => {
                      if (ambientState.currentAudio === audio) ambientState.currentAudio = null;
                      window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    }, { once: true });
                    audio.addEventListener("error", () => {
                      if (ambientState.currentAudio === audio) ambientState.currentAudio = null;
                      window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    }, { once: true });
                    audio.play().catch(() => {
                      window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    });
                    return;
                  } catch (_e) { }
                }
                if ("speechSynthesis" in window) {
                  try {
                    window.speechSynthesis.cancel();
                    const u = new SpeechSynthesisUtterance(spoken);
                    u.rate = 1.18;
                    u.onend = () => window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    u.onerror = () => window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    window.speechSynthesis.speak(u);
                  } catch (_e) {
                    window.__webxOverlay.renderVoiceHud({ state: "idle" });
                  }
                } else {
                  window.__webxOverlay.renderVoiceHud({ state: "idle" });
                }
              }
            );
          }
        );
      };

      const startLocalWhisperVoice = async () => {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          window.__webxOverlay.renderVoiceHud({ state: "idle" });
          setProg(100, "Mic unavailable on this page");
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const chunks = [];
          const rec = new MediaRecorder(stream);
          ambientState.mediaRecorder = rec;
          ambientState.listening = true;
          if (activeMic) activeMic.setAttribute("data-listening", "true");
          setProg(25, "Listening… (Shift+PgUp or pause to send)");

          let vadRaf = 0;
          let peekTimer = 0;
          let peeking = false;
          let heardSpeech = false;
          let audioCtx = null;
          ambientState.liveText = "";
          const cleanupStream = () => {
            if (vadRaf) cancelAnimationFrame(vadRaf);
            if (peekTimer) clearInterval(peekTimer);
            if (audioCtx) audioCtx.close().catch(() => { });
            try { stream.getTracks().forEach((t) => t.stop()); } catch (_e) { }
            ambientState.listening = false;
            ambientState.mediaRecorder = null;
            if (activeMic) activeMic.setAttribute("data-listening", "false");
          };

          // Periodic real-time Whisper transcription peek every 1.4s while speaking
          peekTimer = setInterval(() => {
            if (!ambientState.listening || peeking || !chunks.length || !heardSpeech) return;
            peeking = true;
            const snap = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
            const r = new FileReader();
            r.onloadend = () => {
              const d = String(r.result || "");
              const b = d.includes(",") ? d.split(",")[1] : "";
              if (!b || !ambientState.listening) { peeking = false; return; }
              chrome.runtime.sendMessage(
                { __webx: true, type: "voice:transcribe", payload: { audioBase64: b, mimeType: snap.type || "audio/webm" } },
                (tr) => {
                  peeking = false;
                  if (ambientState.listening && tr && tr.ok && tr.text) {
                    ambientState.liveText = tr.text;
                    window.__webxOverlay.renderVoiceHud({ state: "listening", transcript: `“${tr.text}”` });
                    setProg(45, `“${tr.text}”`);
                  }
                }
              );
            };
            r.readAsDataURL(snap);
          }, 1400);

          rec.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };
          rec.onstop = () => {
            cleanupStream();
            if (!chunks.length || !heardSpeech) {
              window.__webxOverlay.renderVoiceHud({ state: "idle" });
              setProg(100, "No speech detected — tap mic or Shift+PgUp");
              return;
            }
            setProg(55, "Transcribing locally…");
            const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
            const reader = new FileReader();
            reader.onloadend = () => {
              const dataUrl = String(reader.result || "");
              const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
              if (!b64) {
                executeSpoken("");
                return;
              }
              const effLang = (window.__webxI18n && typeof window.__webxI18n.getLang === "function") ? window.__webxI18n.getLang() : (ambientState.lang || "en");
              chrome.runtime.sendMessage(
                { __webx: true, type: "voice:transcribe", payload: { audioBase64: b64, mimeType: blob.type || "audio/webm", lang: effLang } },
                (tr) => {
                  if (tr && tr.ok && tr.text) {
                    executeSpoken(tr.text);
                  } else {
                    window.__webxOverlay.renderVoiceHud({ state: "idle" });
                    setProg(100, (tr && tr.error) || "Start bridge_server.py for local Whisper STT");
                  }
                }
              );
            };
            reader.readAsDataURL(blob);
          };

          rec.start(250);

          // RMS silence-detection VAD (auto-stops 1.2s after speech ends, max 10s)
          try {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            const src = audioCtx.createMediaStreamSource(stream);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            const buf = new Uint8Array(analyser.fftSize);
            let silenceStart = 0;
            let lastLevelPush = 0;
            const startedAt = Date.now();
            const tick = () => {
              if (!ambientState.listening || rec.state !== "recording") return;
              analyser.getByteTimeDomainData(buf);
              let sum = 0;
              for (let k = 0; k < buf.length; k += 1) {
                const v = (buf[k] - 128) / 128;
                sum += v * v;
              }
              const rms = Math.sqrt(sum / buf.length);
              const now = Date.now();
              if (now - lastLevelPush >= 50) {
                lastLevelPush = now;
                window.__webxOverlay.renderVoiceHud({
                  state: "listening",
                  transcript: ambientState.liveText ? `“${ambientState.liveText}”` : "Listening…",
                  level: Math.min(1, rms * 5),
                });
              }
              if (rms > 0.025) {
                heardSpeech = true;
                silenceStart = 0;
              } else if (heardSpeech) {
                if (!silenceStart) silenceStart = now;
                if (now - silenceStart > 650) {
                  rec.stop();
                  return;
                }
              } else if (now - startedAt > 9000) {
                rec.stop();
                return;
              }
              vadRaf = requestAnimationFrame(tick);
            };
            vadRaf = requestAnimationFrame(tick);
          } catch (_e) { }
        } catch (_err) {
          ambientState.listening = false;
          if (activeMic) activeMic.setAttribute("data-listening", "false");
          window.__webxOverlay.renderVoiceHud({ state: "thinking", transcript: "Using Sidepanel mic…" });
          setTimeout(() => window.__webxOverlay.renderVoiceHud({ state: "idle" }), 2000);
          setProg(100, "Site blocked mic — opening Sidepanel mic");
          chrome.runtime.sendMessage({ __webx: true, type: "sidepanel:startVoice" }).catch(() => { });
        }
      };

      // Use MediaRecorder + Local Whisper directly (works reliably in Brave without Google STT)
      startLocalWhisperVoice();
      return true;
    },

    renderSelectionMicroPill: (rect, selectedText) => {
      const clean = String(selectedText || "").trim();
      if (!clean || clean.length < 3 || clean.length > 300 || !rect) return false;
      ensureHost();
      attachObservers();
      if (!selEl) {
        selEl = document.createElement("div");
        selEl.className = "sel-micro-pill";
        shadow.appendChild(selEl);
      }
      selEl.textContent = "";
      selEl.style.display = "inline-flex";
      const top = Math.max(8, Math.min(window.innerHeight - 56, rect.top - 50));
      const left = Math.max(8, Math.min(window.innerWidth - 180, rect.left));
      selEl.style.top = `${top}px`;
      selEl.style.left = `${left}px`;

      const explainBtn = document.createElement("button");
      explainBtn.type = "button";
      explainBtn.className = "sel-micro-btn primary";
      explainBtn.textContent = "Explain";
      explainBtn.addEventListener("click", () => {
        chrome.runtime.sendMessage({
          __webx: true,
          type: "ambient:runSuggestion",
          payload: { intent: "explain_selection", text: clean, context_kind: "selection" },
        }).catch(() => { });
        window.__webxOverlay.hideSelectionMicroPill();
      });

      const clipBtn = document.createElement("button");
      clipBtn.type = "button";
      clipBtn.className = "sel-micro-btn";
      clipBtn.textContent = "Clip";
      clipBtn.addEventListener("click", () => {
        chrome.runtime.sendMessage({
          __webx: true,
          type: "hopper:push",
          payload: { text: clean, url: location.href, title: document.title },
        }).catch(() => { });
        window.__webxOverlay.hideSelectionMicroPill();
      });

      selEl.appendChild(explainBtn);
      selEl.appendChild(clipBtn);
      return true;
    },

    hideSelectionMicroPill: () => {
      if (selEl) selEl.style.display = "none";
      return true;
    },

    getAmbientState: () => ({
      mounted: Boolean(host && host.isConnected && ambientEl && ambientEl.style.display !== "none"),
      collapsed: ambientState.collapsed,
      kind: ambientState.ctx ? ambientState.ctx.kind : "",
      listening: ambientState.listening,
      hostConnected: Boolean(host && host.isConnected),
    }),

    renderVoiceHud: (opts = {}) => {
      const state = String((opts && opts.state) || "idle");
      const transcript = String((opts && opts.transcript) || "").trim();
      const level = typeof opts.level === "number" ? Math.max(0, Math.min(1, opts.level)) : null;
      const bargeIn = Boolean(opts && opts.bargeIn);
      voiceHudState = { state, transcript, level: level || 0 };

      if (state === "idle") {
        if (voiceBlob) {
          try { voiceBlob.stop(); } catch (_e) { }
        }
        if (voiceHudEl) {
          const el = voiceHudEl;
          el.classList.add("closing");
          setTimeout(() => {
            if (voiceHudEl === el) {
              el.remove();
              voiceHudEl = null;
              voiceBlob = null;
            }
          }, 150);
        }
        if (voiceAuraEl) {
          voiceAuraEl.remove();
          voiceAuraEl = null;
        }
        return true;
      }

      ensureHost();
      attachObservers();

      if (!voiceAuraEl) {
        voiceAuraEl = document.createElement("div");
        voiceAuraEl.className = "voice-aura";
        shadow.appendChild(voiceAuraEl);
      }
      voiceAuraEl.setAttribute("data-state", state);

      if (!voiceHudEl) {
        voiceHudEl = document.createElement("button");
        voiceHudEl.type = "button";
        voiceHudEl.className = "voice-pill";
        voiceHudEl.setAttribute("aria-label", "Webx Voice Co-Pilot");

        const dotWrap = document.createElement("span");
        dotWrap.className = "voice-dot-wrap";
        dotWrap.setAttribute("aria-hidden", "true");
        const dot = document.createElement("span");
        dot.className = "voice-dot";
        const ripple = document.createElement("span");
        ripple.className = "voice-ripple";
        dotWrap.appendChild(dot);
        dotWrap.appendChild(ripple);

        const eq = document.createElement("span");
        eq.className = "voice-eq";
        eq.setAttribute("aria-hidden", "true");
        for (let b = 0; b < 5; b += 1) {
          const bar = document.createElement("span");
          bar.className = "voice-eq-bar";
          eq.appendChild(bar);
        }

        const thinkDots = document.createElement("span");
        thinkDots.className = "voice-think-dots";
        thinkDots.setAttribute("aria-hidden", "true");
        for (let d = 0; d < 3; d += 1) {
          const td = document.createElement("span");
          td.className = "voice-think-dot";
          thinkDots.appendChild(td);
        }

        const lbl = document.createElement("span");
        lbl.className = "voice-label";

        if (typeof window.WebxVoiceBlob === "function") {
          const blobCanvas = document.createElement("canvas");
          blobCanvas.className = "voice-blob-canvas";
          blobCanvas.setAttribute("aria-hidden", "true");
          blobCanvas.style.cssText = "width:36px;height:36px;flex-shrink:0;";
          voiceHudEl.appendChild(blobCanvas);
          voiceBlob = new window.WebxVoiceBlob(blobCanvas, { size: 36, mode: state });
        } else {
          voiceHudEl.appendChild(dotWrap);
          voiceHudEl.appendChild(eq);
          voiceHudEl.appendChild(thinkDots);
        }
        voiceHudEl.appendChild(lbl);

        voiceHudEl.addEventListener("click", () => {
          if (ambientState.listening && ambientState.mediaRecorder && ambientState.mediaRecorder.state === "recording") {
            try { ambientState.mediaRecorder.stop(); } catch (_e) { }
          } else {
            try {
              if ("speechSynthesis" in window) window.speechSynthesis.cancel();
            } catch (_e) { }
            window.__webxOverlay.renderVoiceHud({ state: "idle" });
            chrome.runtime.sendMessage({ __webx: true, type: "voice:stopAll" }).catch(() => { });
          }
        });

        shadow.appendChild(voiceHudEl);
      }

      voiceHudEl.setAttribute("data-state", state);
      const lblEl = voiceHudEl.querySelector(".voice-label");
      if (lblEl) {
        lblEl.textContent = transcript || (
          state === "thinking" ? "Thinking…" : (state === "speaking" ? "Speaking" : "Listening…")
        );
      }

      if (voiceBlob) {
        voiceBlob.setState(state);
        if (level !== null && state === "listening") voiceBlob.setLevel(level);
        if (bargeIn) voiceBlob.triggerInterrupt();
      }

      if (level !== null && state === "listening") {
        voiceHudEl.setAttribute("data-live-rms", "true");
        const bars = voiceHudEl.querySelectorAll(".voice-eq-bar");
        const weights = [0.65, 0.9, 1.0, 0.85, 0.6];
        bars.forEach((bar, idx) => {
          const h = Math.round(5 + Math.min(1, level * 4.5 * (weights[idx] || 0.8)) * 15);
          bar.style.height = `${h}px`;
        });
      } else {
        voiceHudEl.removeAttribute("data-live-rms");
      }

      if (bargeIn) {
        voiceHudEl.classList.remove("barge-flash");
        void voiceHudEl.offsetWidth;
        voiceHudEl.classList.add("barge-flash");
        setTimeout(() => {
          if (voiceHudEl) voiceHudEl.classList.remove("barge-flash");
        }, 220);
      }

      return true;
    },

    getVoiceHudState: () => ({
      mounted: Boolean(host && host.isConnected && voiceHudEl && voiceHudEl.isConnected && !voiceHudEl.classList.contains("closing")),
      state: voiceHudState.state,
      transcript: voiceHudState.transcript,
      hasBlobCanvas: Boolean(voiceHudEl && voiceHudEl.querySelector("canvas")),
      blobRunning: Boolean(voiceBlob && voiceBlob.running),
      hostConnected: Boolean(host && host.isConnected),
    }),

    destroyContextBadge: () => {
      if (ambientEl) ambientEl.style.display = "none";
      return true;
    },

    /* ── On-video floating chapter strip (Shadow DOM, dom_untouched) ── */
    renderChapterOverlay: (chapters) => {
      if (!Array.isArray(chapters) || chapters.length === 0) return false;

      const STRIP_STYLES = `
        :host { all: initial; }
        .webx-chapter-strip {
          position: fixed;
          bottom: 70px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 2147483645;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 6px;
          pointer-events: none;
          font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
          animation: webxChaptersIn 300ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        @keyframes webxChaptersIn {
          from { opacity: 0; transform: translateX(-50%) translateY(14px); }
          to   { opacity: 1; transform: translateX(-50%) translateY(0); }
        }
        @keyframes webxChaptersOut {
          from { opacity: 1; transform: translateX(-50%) translateY(0); }
          to   { opacity: 0; transform: translateX(-50%) translateY(10px); }
        }
        .webx-chapter-strip.dismissing {
          animation: webxChaptersOut 200ms ease-in forwards;
        }
        .webx-chapter-header {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 5px 12px;
          border-radius: 999px;
          background: rgba(13, 20, 20, 0.75);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          border: 1px solid rgba(13, 148, 98, 0.35);
          pointer-events: auto;
        }
        .webx-chapter-logo {
          font-size: 11px;
          font-weight: 700;
          color: #0D9462;
          letter-spacing: -0.01em;
        }
        .webx-chapter-label {
          font-size: 11px;
          font-weight: 600;
          color: rgba(255,255,255,0.65);
          letter-spacing: 0.03em;
          text-transform: uppercase;
        }
        .webx-chapter-close {
          background: none;
          border: none;
          color: rgba(255,255,255,0.45);
          font-size: 12px;
          cursor: pointer;
          padding: 0 2px;
          line-height: 1;
          pointer-events: auto;
          min-width: 20px;
          min-height: 20px;
        }
        .webx-chapter-close:hover { color: #fff; }
        .webx-chapter-pills {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          justify-content: center;
          max-width: 580px;
          pointer-events: auto;
        }
        .webx-chapter-pill {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 7px 13px;
          border-radius: 999px;
          background: rgba(13, 20, 20, 0.82);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          border: 1px solid rgba(255,255,255,0.10);
          cursor: pointer;
          min-height: 36px;
          box-sizing: border-box;
          transition: background 120ms ease, border-color 120ms ease, transform 100ms ease;
        }
        .webx-chapter-pill:hover {
          background: rgba(13, 148, 98, 0.22);
          border-color: rgba(13, 148, 98, 0.55);
          transform: translateY(-2px);
        }
        .webx-chapter-pill:active { transform: scale(0.96); }
        .webx-chapter-pill-time {
          font-size: 11.5px;
          font-weight: 700;
          color: #34D399;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
        }
        .webx-chapter-pill-name {
          font-size: 12px;
          font-weight: 500;
          color: rgba(255,255,255,0.88);
          white-space: nowrap;
          max-width: 100px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        @media (prefers-reduced-motion: reduce) {
          .webx-chapter-strip, .webx-chapter-strip.dismissing { animation: none !important; }
          .webx-chapter-pill { transition: none !important; }
        }
      `;

      // Remove existing chapter overlay
      const existingHost = document.getElementById("__webx_chapter_overlay_host");
      if (existingHost) existingHost.remove();

      const host = document.createElement("div");
      host.id = "__webx_chapter_overlay_host";
      host.style.cssText = "all:initial;position:fixed;bottom:70px;left:0;right:0;z-index:2147483645;pointer-events:none;";

      const shadow = host.attachShadow({ mode: "closed" });

      const style = document.createElement("style");
      style.textContent = STRIP_STYLES;
      shadow.appendChild(style);

      const strip = document.createElement("div");
      strip.className = "webx-chapter-strip";

      // Header row
      const header = document.createElement("div");
      header.className = "webx-chapter-header";
      const logo = document.createElement("span");
      logo.className = "webx-chapter-logo";
      logo.textContent = "Webx";
      const lbl = document.createElement("span");
      lbl.className = "webx-chapter-label";
      lbl.textContent = "Chapters";
      const closeBtn = document.createElement("button");
      closeBtn.className = "webx-chapter-close";
      closeBtn.setAttribute("aria-label", "Close chapter overlay");
      closeBtn.textContent = "✕";
      header.appendChild(logo);
      header.appendChild(lbl);
      header.appendChild(closeBtn);

      // Pills row
      const pillsRow = document.createElement("div");
      pillsRow.className = "webx-chapter-pills";

      for (const ch of chapters) {
        const pill = document.createElement("button");
        pill.className = "webx-chapter-pill";
        pill.setAttribute("type", "button");
        pill.setAttribute("aria-label", `Jump to ${ch.formatted_time || "00:00"} — ${ch.title || ch.summary || ""}`);

        const timeSpan = document.createElement("span");
        timeSpan.className = "webx-chapter-pill-time";
        timeSpan.textContent = ch.formatted_time || "00:00";

        const nameSpan = document.createElement("span");
        nameSpan.className = "webx-chapter-pill-name";
        nameSpan.textContent = ch.title || ch.summary || "";

        pill.appendChild(timeSpan);
        pill.appendChild(nameSpan);

        pill.addEventListener("click", () => {
          const startSec = Number(ch.start_sec ?? ch.start ?? 0);
          // Seek the video directly on the page first
          const video = document.querySelector("video");
          if (video && Number.isFinite(startSec)) {
            video.currentTime = startSec;
            video.play().catch(() => { });
          }
          // Also notify background for receipt/logging
          chrome.runtime.sendMessage({
            __webx: true,
            type: "video:seek",
            payload: { timestamp_sec: startSec, formatted_time: ch.formatted_time },
          }).catch(() => { });
          // Flash the pill briefly to confirm
          pill.style.background = "rgba(13,148,98,0.45)";
          setTimeout(() => { pill.style.background = ""; }, 400);
        });

        pillsRow.appendChild(pill);
      }

      strip.appendChild(header);
      strip.appendChild(pillsRow);
      shadow.appendChild(strip);
      document.documentElement.appendChild(host);

      const dismiss = () => {
        strip.classList.add("dismissing");
        setTimeout(() => { host.remove(); }, 210);
      };
      closeBtn.addEventListener("click", dismiss);

      // Auto-dismiss after 25 seconds (long enough to pick a chapter)
      const timer = setTimeout(dismiss, 25000);
      closeBtn.addEventListener("click", () => clearTimeout(timer), { once: true });

      return true;
    },

    destroyChapterOverlay: () => {
      const host = document.getElementById("__webx_chapter_overlay_host");
      if (host) host.remove();
      return true;
    },

    runXrayLens: async () => {
      const canvas = window.__webxLensCanvas;
      const scanner = window.__webxXrayScanner;
      if (!canvas || !scanner) return { ok: false, error: "Lens or scanner unavailable" };
      canvas.clear();
      canvas.mount();

      const scan = scanner.scanDom();
      const serializableFindings = (scan.findings || []).map((f) => ({
        id: f.id,
        category: f.category,
        badge: f.badge,
        title: f.title,
        detail: f.detail,
      }));

      let remote = { ok: true, memory_contradictions: [], fine_print_traps: [] };
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
        remote = await new Promise((resolve) => {
          let settled = false;
          const finish = (val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(val || { ok: true, memory_contradictions: [], fine_print_traps: [] });
          };
          const timer = setTimeout(() => finish(), 4500);
          try {
            chrome.runtime.sendMessage(
              {
                __webx: true,
                type: "xray:analyze",
                payload: {
                  url: location.href,
                  title: document.title,
                  text: scan.sanitizedText,
                  dom_findings: serializableFindings,
                },
              },
              (res) => finish(res)
            );
          } catch (_e) {
            finish();
          }
        });
      }

      const allFindings = [];
      const addFinding = (f) => {
        allFindings.push({
          color: f.color || "amber",
          badge: f.badge || "Warning",
          title: f.title || "Finding",
          why: f.why || "",
          evidence: String(f.evidence || f.quote || f.detail || "").slice(0, 80),
          sectionName: f.sectionName || f.whereLabel || "",
          whereLabel: f.whereLabel || "",
          element: f.element || null,
          rect: f.rect || null,
        });
      };

      for (const trap of scan.traps || []) {
        addFinding(trap);
        canvas.pinToElement(trap.element || trap.rect, {
          color: "red",
          badge: trap.badge || "Injection",
          title: trap.title,
          why: trap.why,
          evidence: trap.evidence || trap.quote || trap.detail,
        });
      }
      for (const dp of scan.darkPatterns || []) {
        addFinding(dp);
        canvas.pinToElement(dp.element || dp.rect, {
          color: "amber",
          badge: dp.badge || "Dark Pattern",
          title: dp.title,
          why: dp.why,
          evidence: dp.evidence || dp.quote || dp.detail,
        });
      }

      const memConflicts = Array.isArray(remote.memory_contradictions) ? remote.memory_contradictions : [];
      const finePrints = Array.isArray(remote.fine_print_traps) ? remote.fine_print_traps : [];
      const findAnchor = (window.__webxXrayScanner && typeof window.__webxXrayScanner.findAnchorForText === "function")
        ? window.__webxXrayScanner.findAnchorForText
        : () => null;

      const unanchoredFindings = [];
      memConflicts.forEach((mc) => {
        const hit = findAnchor(mc.quote || mc.detail || mc.title);
        const item = {
          color: "purple",
          badge: "MEMORY",
          title: mc.title || "Memory Contradiction",
          why: mc.why || mc.detail || "",
          evidence: String(mc.evidence || mc.quote || mc.detail || "").slice(0, 80),
          sectionName: mc.where_label || "Visited tab",
          element: hit ? hit.element : null,
          rect: hit ? hit.rect : null,
        };
        addFinding(item);
        if (hit) {
          canvas.pinToElement(hit.element || hit.rect, item);
        } else {
          unanchoredFindings.push({ ...item, detail: item.why || item.evidence });
        }
      });

      const extraFinePrints = [];
      const domDetailsLower = (scan.darkPatterns || []).map((d) => String(d.evidence || d.detail || "").toLowerCase());
      finePrints.forEach((fp) => {
        const fpLow = String(fp.evidence || fp.detail || "").toLowerCase().slice(0, 32);
        const alreadyInDom = fpLow && domDetailsLower.some((d) => d.includes(fpLow) || fpLow.includes(d.slice(0, 24)));
        if (alreadyInDom) return;
        extraFinePrints.push(fp);
        const hit = findAnchor(fp.quote || fp.detail || fp.title);
        const item = {
          color: "amber",
          badge: "FINE PRINT",
          title: fp.title || "Fine-Print Trap",
          why: fp.why || fp.detail || "",
          evidence: String(fp.evidence || fp.quote || fp.detail || "").slice(0, 80),
          sectionName: fp.where_label || "Terms section",
          element: hit ? hit.element : null,
          rect: hit ? hit.rect : null,
        };
        addFinding(item);
        if (hit) {
          canvas.pinToElement(hit.element || hit.rect, item);
        } else {
          unanchoredFindings.push({ ...item, detail: item.why || item.evidence });
        }
      });

      if (unanchoredFindings.length && typeof canvas.mountCard === "function") {
        const card = document.createElement("section");
        card.className = "lens-panel";
        card.style.position = "fixed";
        card.style.top = "66px";
        card.style.left = "50%";
        card.style.transform = "translateX(-50%)";
        card.style.width = "min(440px, calc(100vw - 32px))";
        card.style.pointerEvents = "auto";
        const detailsEl = document.createElement("details");
        detailsEl.open = true;
        const summaryEl = document.createElement("summary");
        summaryEl.style.cursor = "pointer";
        summaryEl.style.fontWeight = "700";
        summaryEl.style.fontSize = "12px";
        summaryEl.textContent = `X-Ray Findings (${unanchoredFindings.length})`;
        detailsEl.appendChild(summaryEl);
        const listEl = document.createElement("div");
        listEl.style.display = "flex";
        listEl.style.flexDirection = "column";
        listEl.style.gap = "6px";
        listEl.style.marginTop = "8px";
        for (const item of unanchoredFindings) {
          const row = document.createElement("div");
          row.style.fontSize = "12px";
          row.style.padding = "6px 8px";
          row.style.borderRadius = "8px";
          row.style.background = item.color === "purple" ? "rgba(124, 58, 237, 0.14)" : "rgba(217, 119, 6, 0.14)";
          const b = document.createElement("strong");
          b.textContent = `[${item.badge}] ${item.title}: `;
          row.appendChild(b);
          row.appendChild(document.createTextNode(item.detail));
          listEl.appendChild(row);
        }
        detailsEl.appendChild(listEl);

        const hasBillingTrap = unanchoredFindings.some((it) =>
          /renew|fee|lock|price|billing|trial|commit/i.test(`${it.title} ${it.detail}`)
        );
        if (hasBillingTrap && window.__webxNarratedDiagram && typeof window.__webxNarratedDiagram.openFromPage === "function") {
          const tlBtn = document.createElement("button");
          tlBtn.type = "button";
          tlBtn.className = "lens-summary-btn primary";
          tlBtn.style.marginTop = "8px";
          tlBtn.textContent = (window.__webxI18n && window.__webxI18n.t("show_as_timeline")) || "Show as Timeline";
          tlBtn.addEventListener("click", () => {
            window.__webxNarratedDiagram.openFromPage("terms_timeline", {
              extracted_facts: unanchoredFindings.map((it) => it.detail),
            });
          });
          detailsEl.appendChild(tlBtn);
        }

        card.appendChild(detailsEl);
        canvas.mountCard("xray-findings", card);
      }

      const trapCount = (scan.traps || []).length;
      const dpCount = (scan.darkPatterns || []).length + extraFinePrints.length;
      const memCount = memConflicts.length;
      const total = trapCount + dpCount + memCount;

      const i18nX = window.__webxI18n;
      const summaryText = total > 0
        ? (i18nX ? i18nX.t("xray_summary", { traps: trapCount, dark: dpCount, memory: memCount }) : `X-Ray: ${trapCount} traps · ${dpCount} dark patterns · ${memCount} memory conflicts`)
        : (i18nX ? i18nX.t("xray_clear") : "X-Ray Clear: 0 hidden traps detected");

      canvas.showSummaryBanner({
        text: summaryText,
        tone: total > 0 ? (trapCount > 0 ? "red" : "amber") : "emerald",
        inspectCount: allFindings.length,
        onInspect: total > 0 && typeof canvas.toggleInspectDrawer === "function"
          ? () => canvas.toggleInspectDrawer(allFindings, { title: `Where & Why (${allFindings.length})` })
          : undefined,
        onSpeak: total > 0
          ? () => {
            const uniqueTitles = [];
            for (const f of allFindings) {
              const t = String(f.title || "").trim();
              if (t && !uniqueTitles.includes(t)) uniqueTitles.push(t);
              if (uniqueTitles.length >= 3) break;
            }
            const catchesStr = uniqueTitles.length
              ? `Key catches include ${uniqueTitles.join(", ")}.`
              : "";
            const spoken = `X-Ray found ${total} issue${total === 1 ? "" : "s"} on this page. ${catchesStr} Click Inspect to review where each catch appears and why it matters.`.replace(/\s+/g, " ").trim();
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
              chrome.runtime.sendMessage({ __webx: true, type: "voice:speak", payload: { text: spoken, voice: "Juno" } }, () => { });
            }
          }
          : undefined,
      });

      return { ok: true, traps: trapCount, darkPatterns: dpCount, memoryConflicts: memCount, total };
    },

    getXrayStatus: () => ({
      mounted: Boolean(document.querySelector('[data-webx-lens-host="true"]')),
      count: window.__webxLensCanvas ? window.__webxLensCanvas._debugCount() : 0,
    }),
  };

  if (!window.__webxOverlayBound && typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    window.__webxOverlayBound = true;
    window.addEventListener("keydown", (e) => {
      const isPgUp = e.key === "PageUp" || e.key === "Prior" || e.code === "PageUp";
      if (e.shiftKey && isPgUp && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (window.__webxOverlay && typeof window.__webxOverlay.toggleAmbientVoice === "function") {
          window.__webxOverlay.toggleAmbientVoice();
        }
      }
    }, true);
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.__webx && msg.type === "webx:tts_stop_all") {
        if (typeof window.__webxStopOverlayAudio === "function") window.__webxStopOverlayAudio();
        else if (typeof speechSynthesis !== "undefined") try { speechSynthesis.cancel(); } catch (_e) { }
      } else if (msg && msg.__webx && msg.type === "explain:startCinema") {
        if (window.__webxExplainVisuals && typeof window.__webxExplainVisuals.start === "function") {
          const started = window.__webxExplainVisuals.start(msg.payload || {});
          sendResponse({ ok: Boolean(started), started: Boolean(started) });
          return false;
        }
        sendResponse({ ok: false, started: false, error: "ExplainVisuals unavailable" });
        return false;
      } else if (msg && msg.__webx && msg.type === "xray:run" && window.__webxOverlay && typeof window.__webxOverlay.runXrayLens === "function") {
        window.__webxOverlay.runXrayLens();
      }
    });
  }

  const isLocalTestHost = typeof location !== "undefined" && (location.hostname === "127.0.0.1" || location.hostname === "localhost");
  if (isLocalTestHost) {
    document.addEventListener("__webx_overlay_req", () => {
      const method = document.documentElement.getAttribute("data-webx-method");
      const argsRaw = document.documentElement.getAttribute("data-webx-args");
      let args;
      if (argsRaw) {
        try { args = JSON.parse(argsRaw); } catch (_e) { args = argsRaw; }
      }
      const api = window.__webxOverlay;
      if (api && typeof api[method] === "function") {
        const res = args !== undefined ? api[method](args) : api[method]();
        document.documentElement.setAttribute("data-webx-res", JSON.stringify(res !== undefined ? res : null));
      }
    });
  }
})();
