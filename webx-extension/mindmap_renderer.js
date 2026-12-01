/* Webx Interactive Pure-SVG Mindmap Renderer (markmap-inspired bezier branches).
 * createElement / createElementNS + textContent only. Zero dynamic code.
 */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  }

  function render(container, tree, handlers = {}) {
    if (!container) return null;
    container.textContent = "";

    const safeTree = tree && typeof tree === "object" ? tree : { root: "Webx Mindmap", children: [] };
    const collapsedSet = new Set();
    let zoom = 1;
    let panX = 0;
    let panY = 0;

    const wrap = document.createElement("section");
    wrap.className = "wx-mindmap-wrap";
    wrap.setAttribute("data-testid", "wx-mindmap-stage");

    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px;";

    const mkBtn = (label, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn-secondary";
      b.style.minHeight = "44px";
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };

    const svgWrap = document.createElement("div");
    svgWrap.style.cssText = "border:1px solid var(--line, #cbd5e1);border-radius:14px;overflow:hidden;background:#0f172a;position:relative;";

    let svg = null;
    function draw() {
      svgWrap.textContent = "";
      const children = Array.isArray(safeTree.children) ? safeTree.children : [];
      const rowCount = Math.max(3, children.reduce((acc, c) => {
        const sub = (!collapsedSet.has(c.label) && Array.isArray(c.children)) ? c.children.length : 0;
        return acc + Math.max(1, sub);
      }, 0));
      const height = Math.max(200, rowCount * 38 + 32);
      const width = 740;

      svg = svgEl("svg", {
        viewBox: `${panX} ${panY} ${Math.round(width / zoom)} ${Math.round(height / zoom)}`,
        class: "wx-mindmap-svg",
        style: "display:block;width:100%;height:auto;min-height:180px;",
        role: "img",
        "aria-label": safeTree.root || "Webx Mindmap",
      });
      svg.appendChild(svgEl("rect", { x: 0, y: 0, width, height, fill: "#0f172a" }));

      const rootX = 100;
      const rootY = Math.round(height / 2);

      let curY = 26;
      children.forEach((branch) => {
        const allSub = Array.isArray(branch.children) ? branch.children : [];
        const isCollapsed = collapsedSet.has(branch.label);
        const sub = !isCollapsed ? allSub : [];
        const span = Math.max(1, sub.length) * 36;
        const bx = 320;
        const by = curY + Math.round(span / 2) - 6;

        svg.appendChild(svgEl("path", {
          d: `M ${rootX + 75} ${rootY} C ${rootX + 135} ${rootY}, ${bx - 105} ${by}, ${bx - 60} ${by}`,
          fill: "none", stroke: "#10b981", "stroke-width": 2.2, "stroke-opacity": "0.85",
        }));

        const gBranch = svgEl("g", { style: "cursor:pointer;" });
        const branchTitle = svgEl("title");
        branchTitle.textContent = String(branch.detail || branch.label || "");
        gBranch.appendChild(branchTitle);
        gBranch.appendChild(svgEl("rect", {
          x: bx - 60, y: by - 15, width: 170, height: 30, rx: 10,
          fill: "#064e3b", stroke: "#34d399", "stroke-width": 1.6,
        }));
        const bTxt = svgEl("text", { x: bx + (allSub.length ? 16 : 25), y: by + 4, "text-anchor": "middle", fill: "#ecfdf5", "font-size": "12", "font-weight": "700" });
        bTxt.textContent = String(branch.label || "").slice(0, allSub.length ? 20 : 22);
        gBranch.appendChild(bTxt);
        gBranch.addEventListener("click", () => {
          if (typeof branch.timestamp_sec === "number" && handlers.onSeekVideo) {
            handlers.onSeekVideo(branch.timestamp_sec, branch.formatted_time || "");
          } else if (branch.tabId && handlers.onFocusTab) handlers.onFocusTab(branch.tabId);
          else if (handlers.onExplainNode) handlers.onExplainNode(branch);
        });
        svg.appendChild(gBranch);

        if (allSub.length > 0) {
          const gToggle = svgEl("g", { style: "cursor:pointer;", role: "button", "aria-label": `${isCollapsed ? "Expand" : "Collapse"} ${branch.label || "branch"}` });
          gToggle.appendChild(svgEl("circle", {
            cx: bx + 96, cy: by, r: 9,
            fill: "#022c22", stroke: "#34d399", "stroke-width": 1.2,
          }));
          const tTxt = svgEl("text", { x: bx + 96, y: by + 4, "text-anchor": "middle", fill: "#a7f3d0", "font-size": "12", "font-weight": "700" });
          tTxt.textContent = isCollapsed ? "+" : "−";
          gToggle.appendChild(tTxt);
          gToggle.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (collapsedSet.has(branch.label)) collapsedSet.delete(branch.label);
            else collapsedSet.add(branch.label);
            draw();
          });
          svg.appendChild(gToggle);
        }

        sub.forEach((leaf, lIdx) => {
          const lx = 570;
          const ly = curY + lIdx * 36 + 12;
          svg.appendChild(svgEl("path", {
            d: `M ${bx + 110} ${by} C ${bx + 145} ${by}, ${lx - 90} ${ly}, ${lx - 65} ${ly}`,
            fill: "none", stroke: "#38bdf8", "stroke-width": 1.6, "stroke-opacity": "0.7",
          }));
          const gLeaf = svgEl("g", { style: "cursor:pointer;" });
          const leafTitle = svgEl("title");
          leafTitle.textContent = String(leaf.detail || leaf.label || "");
          gLeaf.appendChild(leafTitle);
          gLeaf.appendChild(svgEl("rect", {
            x: lx - 65, y: ly - 13, width: 175, height: 26, rx: 8,
            fill: "#1e293b", stroke: "#475569", "stroke-width": 1.2,
          }));
          const lTxt = svgEl("text", { x: lx + 22, y: ly + 4, "text-anchor": "middle", fill: "#e2e8f0", "font-size": "11" });
          lTxt.textContent = String(leaf.label || "").slice(0, 24);
          gLeaf.appendChild(lTxt);
          gLeaf.addEventListener("click", () => {
            if (typeof leaf.timestamp_sec === "number" && handlers.onSeekVideo) {
              handlers.onSeekVideo(leaf.timestamp_sec, leaf.formatted_time || "");
            } else if (leaf.tabId && handlers.onFocusTab) handlers.onFocusTab(leaf.tabId);
            else if (handlers.onExplainNode) handlers.onExplainNode(leaf);
          });
          svg.appendChild(gLeaf);
        });

        curY += span + 10;
      });

      const rootTitle = svgEl("title");
      rootTitle.textContent = String(safeTree.root || "Mindmap");
      const rootRect = svgEl("rect", {
        x: rootX - 75, y: rootY - 22, width: 150, height: 44, rx: 12,
        fill: "#059669", stroke: "#a7f3d0", "stroke-width": 2,
      });
      rootRect.appendChild(rootTitle);
      svg.appendChild(rootRect);
      const rTxt = svgEl("text", { x: rootX, y: rootY + 5, "text-anchor": "middle", fill: "#ffffff", "font-size": "13", "font-weight": "800" });
      rTxt.textContent = String(safeTree.root || "Mindmap").slice(0, 20);
      svg.appendChild(rTxt);
      svgWrap.appendChild(svg);
    }

    bar.appendChild(mkBtn("Zoom +", () => { zoom = Math.min(2.0, zoom + 0.2); draw(); }));
    bar.appendChild(mkBtn("Zoom -", () => { zoom = Math.max(0.6, zoom - 0.2); draw(); }));
    bar.appendChild(mkBtn("Reset View", () => { zoom = 1; panX = 0; panY = 0; draw(); }));
    bar.appendChild(mkBtn("Export offline SVG", () => {
      if (!svg) return;
      const xml = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "webx-mindmap.svg";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }));

    wrap.appendChild(bar);
    wrap.appendChild(svgWrap);
    draw();
    container.appendChild(wrap);
    return { redraw: draw };
  }

  global.WebxMindmapRenderer = { render };
})(typeof window !== "undefined" ? window : globalThis);
