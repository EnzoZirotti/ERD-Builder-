/* ======================================================================
   ERD BUILDER — Canvas Rendering Engine v2
   Rendering, viewport, interactions, tooltips, collapsible,
   snap-to-grid, multi-select, force layout, connection highlighting.
   ====================================================================== */

(function () {
    'use strict';

    const ERD = window.ERD = {
        nodes: [],
        connections: [],
        searchQuery: '',
        viewport: { x: 0, y: 0, scale: 1, drag: null },
        canvas: null,
        ctx: null,
        minimapCanvas: null,
        minimapCtx: null,
        selectedNodes: new Set(),
        highlightedNode: null,
        hoveredNode: null,
        hoveredConnection: null,
        snapToGrid: false,
        snapSize: 20,
        isDarkMode: true,
        history: [],
        historyIndex: -1,
        maxHistory: 50,

        // Public API
        init,
        buildGraph,
        arrangeGrid,
        resetView,
        fitAll,
        fitSelection,
        zoomIn,
        zoomOut,
        exportPNG,
        exportSVG,
        exportSQL,
        forceLayout,
        toggleSnap,
        toggleCollapse,
        selectAll,
        clearSelection,
        deleteSelected,
        addTable,
        editTable,
        deleteTable,
        addColumn,
        editColumn,
        deleteColumn,
        addRelationship,
        deleteRelationship,
        pushHistory,
        undo,
        redo,
        getState,
        loadState,
        saveToLocalStorage,
        loadFromLocalStorage,
        getNodeAt,
        getConnectionAt,
    };

    // ---- Constants ----
    const NODE_W = 240;
    const NODE_PAD = 16;
    const HEADER_H = 40;
    const COL_H = 22;
    const COLLAPSED_H = HEADER_H + 8;
    const GAP = 60;
    const MIN_SCALE = 0.05;
    const MAX_SCALE = 5;
    const LINE_W = 1.8;
    const ARROW_SZ = 10;
    const CARD_RADIUS = 10;
    const SNAP_GRID = 20;

    // ---- Colors (updated by theme) ----
    let COLORS = {};
    function updateColors() {
        const dark = ERD.isDarkMode;
        COLORS = {
            canvasBg: dark ? '#0f1117' : '#f8f9fb',
            gridDot: dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)',
            nodeBg: dark ? '#1c1f2e' : '#ffffff',
            nodeBorder: dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.1)',
            nodeHeader: dark ? '#232738' : '#f0f1f5',
            nodeTitle: dark ? '#e8eaf0' : '#1a1d2e',
            colText: dark ? '#c4c8d8' : '#3a3f52',
            colType: dark ? '#555a6e' : '#9da3b4',
            connFK: '#5b9cf5',
            connMatch: '#fdd835',
            connPK: '#4caf50',
            connDefault: '#757575',
            highlight: '#6c63ff',
            selected: '#6c63ff',
            dimmed: dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)',
            cardText: dark ? '#8b8fa3' : '#6b7085',
            selBox: 'rgba(108,99,255,0.15)',
            selBorder: 'rgba(108,99,255,0.5)',
            shadow: dark ? 'rgba(0,0,0,0.4)' : 'rgba(0,0,0,0.08)',
            snapLine: 'rgba(108,99,255,0.3)',
        };
    }

    const CONNECTION_COLORS = {
        foreign_key: '#5b9cf5',
        column_match: '#fdd835',
        primary_key: '#4caf50',
        default: '#757575',
    };

    // ---- Init ----
    function init() {
        ERD.canvas = document.getElementById('canvas');
        ERD.ctx = ERD.canvas.getContext('2d');
        const mmEl = document.querySelector('.minimap canvas');
        if (mmEl) { ERD.minimapCanvas = mmEl; ERD.minimapCtx = mmEl.getContext('2d'); }
        updateColors();
        resizeCanvas();
        window.addEventListener('resize', resizeCanvas);
        window.addEventListener('themeChanged', e => {
            ERD.isDarkMode = e.detail.dark;
            updateColors();
        });
        attachInput();
        animate();
    }

    function resizeCanvas() {
        const c = document.querySelector('.canvas-area');
        if (!c) return;
        ERD.canvas.width = c.clientWidth;
        ERD.canvas.height = c.clientHeight;
        if (ERD.minimapCanvas) {
            ERD.minimapCanvas.width = ERD.minimapCanvas.parentElement.clientWidth;
            ERD.minimapCanvas.height = ERD.minimapCanvas.parentElement.clientHeight;
        }
    }

    // ---- Coordinate helpers ----
    function tx(x) { return (x - ERD.viewport.x) * ERD.viewport.scale; }
    function ty(y) { return (y - ERD.viewport.y) * ERD.viewport.scale; }
    function itx(sx) { return sx / ERD.viewport.scale + ERD.viewport.x; }
    function ity(sy) { return sy / ERD.viewport.scale + ERD.viewport.y; }

    function snapVal(v) { return ERD.snapToGrid ? Math.round(v / SNAP_GRID) * SNAP_GRID : v; }

    // ---- roundRect polyfill ----
    function roundRect(ctx, x, y, w, h, r) {
        if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
        else {
            ctx.beginPath();
            ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
            ctx.arcTo(x + w, y, x + w, y + r, r); ctx.lineTo(x + w, y + h - r);
            ctx.arcTo(x + w, y + h, x + w - r, y + h, r); ctx.lineTo(x + r, y + h);
            ctx.arcTo(x, y + h, x, y + h - r, r); ctx.lineTo(x, y + r);
            ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
        }
    }

    // ---- Compute node height ----
    function nodeHeight(node) {
        if (node.collapsed) return COLLAPSED_H;
        return HEADER_H + 8 + node.columns.length * COL_H + 12;
    }

    // ---- Draw table node ----
    function drawTable(node) {
        const ctx = ERD.ctx;
        const vp = ERD.viewport;
        node.height = nodeHeight(node);
        const sx = tx(node.x), sy = ty(node.y);
        const sw = NODE_W * vp.scale, sh = node.height * vp.scale;

        // Culling
        if (sx + sw < 0 || sy + sh < 0 || sx > ERD.canvas.width || sy > ERD.canvas.height) return;

        // Search dimming
        const isSearching = ERD.searchQuery.length > 0;
        const matchesSearch = node.name.toLowerCase().includes(ERD.searchQuery.toLowerCase());
        const isHighlighted = ERD.highlightedNode === node;
        const isConnectedToHighlight = ERD.highlightedNode && ERD.connections.some(c =>
            (c.source === ERD.highlightedNode && c.target === node) ||
            (c.target === ERD.highlightedNode && c.source === node)
        );
        const shouldDim = (isSearching && !matchesSearch) ||
            (ERD.highlightedNode && !isHighlighted && !isConnectedToHighlight);
        const alpha = shouldDim ? 0.15 : 1;
        const isSelected = ERD.selectedNodes.has(node);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(sx, sy);
        ctx.scale(vp.scale, vp.scale);

        // Shadow
        ctx.shadowColor = COLORS.shadow;
        ctx.shadowBlur = isSelected ? 20 : 14;
        ctx.shadowOffsetY = 4;

        // Card body
        roundRect(ctx, 0, 0, NODE_W, node.height, CARD_RADIUS);
        ctx.fillStyle = COLORS.nodeBg;
        ctx.fill();
        ctx.shadowColor = 'transparent';

        // Border
        if (isSelected) {
            ctx.strokeStyle = COLORS.selected;
            ctx.lineWidth = 2;
            ctx.setLineDash([]);
        } else if (isHighlighted) {
            ctx.strokeStyle = COLORS.highlight;
            ctx.lineWidth = 2;
            ctx.setLineDash([]);
        } else {
            ctx.strokeStyle = COLORS.nodeBorder;
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
        }
        ctx.stroke();

        // Header background
        ctx.save();
        roundRect(ctx, 0, 0, NODE_W, HEADER_H, CARD_RADIUS);
        ctx.clip();
        ctx.fillStyle = node.color || COLORS.nodeHeader;
        ctx.fillRect(0, 0, NODE_W, HEADER_H);
        ctx.restore();

        // Header bottom line
        ctx.strokeStyle = COLORS.nodeBorder;
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(0, HEADER_H); ctx.lineTo(NODE_W, HEADER_H); ctx.stroke();

        // Table name
        ctx.fillStyle = COLORS.nodeTitle;
        ctx.font = 'bold 13px Inter, sans-serif';
        ctx.fillText(node.name, NODE_PAD, 26);

        // Collapse indicator
        ctx.fillStyle = COLORS.colType;
        ctx.font = '10px Inter, sans-serif';
        const collapseIcon = node.collapsed ? '▶' : '▼';
        ctx.fillText(collapseIcon, NODE_W - 28, 26);

        // Column count badge
        const badge = `${node.columns.length}`;
        ctx.font = '500 9px Inter, sans-serif';
        const bw = ctx.measureText(badge).width + 10;
        ctx.fillStyle = 'rgba(108,99,255,0.15)';
        roundRect(ctx, NODE_W - 28 - bw - 6, 12, bw, 17, 4);
        ctx.fill();
        ctx.fillStyle = '#6c63ff';
        ctx.fillText(badge, NODE_W - 28 - bw, 24);

        // Columns (if not collapsed)
        if (!node.collapsed) {
            node.columns.forEach((col, i) => {
                const cy = HEADER_H + 8 + i * COL_H;
                const conns = node.columnConnections[col] || [];

                // Dot indicator
                if (conns.length > 0) {
                    const dotColor = conns.length > 1 ? '#e53935' :
                        CONNECTION_COLORS[conns[0].type] || COLORS.connDefault;
                    ctx.fillStyle = dotColor;
                    ctx.beginPath(); ctx.arc(NODE_PAD - 4, cy + 6, 3, 0, Math.PI * 2); ctx.fill();
                }

                // Column name
                ctx.fillStyle = conns.length > 0 ? COLORS.nodeTitle : COLORS.colText;
                ctx.font = `${conns.length > 0 ? '600' : '400'} 12px Inter, sans-serif`;
                ctx.fillText(col, NODE_PAD + 4, cy + 10);

                // Type (right-aligned)
                if (node.types && node.types[col]) {
                    ctx.fillStyle = COLORS.colType;
                    ctx.font = '400 10px "JetBrains Mono", monospace';
                    const tw = ctx.measureText(node.types[col]).width;
                    ctx.fillText(node.types[col], NODE_W - NODE_PAD - tw, cy + 10);
                }
            });
        }

        ctx.restore();
    }

    // ---- Smart connection points ----
    function getConnectionPoints(src, tgt) {
        const sCx = src.x + NODE_W / 2, sCy = src.y + src.height / 2;
        const tCx = tgt.x + NODE_W / 2, tCy = tgt.y + tgt.height / 2;
        const dx = tCx - sCx, dy = tCy - sCy;
        let sx, sy, ex, ey;

        if (Math.abs(dx) > Math.abs(dy)) {
            if (dx > 0) { sx = src.x + NODE_W; ex = tgt.x; }
            else { sx = src.x; ex = tgt.x + NODE_W; }
            sy = sCy; ey = tCy;
        } else {
            if (dy > 0) { sy = src.y + src.height; ey = tgt.y; }
            else { sy = src.y; ey = tgt.y + tgt.height; }
            sx = sCx; ex = tCx;
        }
        return { sx, sy, ex, ey };
    }

    // ---- Draw connection ----
    function drawConnection(conn) {
        if (!conn.source || !conn.target) return;
        const ctx = ERD.ctx;

        const isSearching = ERD.searchQuery.length > 0;
        const srcMatch = conn.source.name.toLowerCase().includes(ERD.searchQuery.toLowerCase());
        const tgtMatch = conn.target.name.toLowerCase().includes(ERD.searchQuery.toLowerCase());
        const isHighlighted = ERD.highlightedNode &&
            (conn.source === ERD.highlightedNode || conn.target === ERD.highlightedNode);
        const shouldDim = (isSearching && !srcMatch && !tgtMatch) ||
            (ERD.highlightedNode && !isHighlighted);
        const alpha = shouldDim ? 0.06 : 1;
        const isHovered = ERD.hoveredConnection === conn;

        ctx.save();
        ctx.globalAlpha = alpha;

        const { sx, sy, ex, ey } = getConnectionPoints(conn.source, conn.target);
        const sSx = tx(sx), sSy = ty(sy), sEx = tx(ex), sEy = ty(ey);
        const midX = (sSx + sEx) / 2, midY = (sSy + sEy) / 2;

        // Line
        ctx.strokeStyle = isHovered ? '#fff' : conn.color;
        ctx.lineWidth = isHovered ? 2.5 : LINE_W;
        ctx.setLineDash(conn.type === 'column_match' ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(sSx, sSy);
        if (Math.abs(sEx - sSx) > Math.abs(sEy - sSy)) {
            ctx.bezierCurveTo(midX, sSy, midX, sEy, sEx, sEy);
        } else {
            ctx.bezierCurveTo(sSx, midY, sEx, midY, sEx, sEy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Arrow
        const angle = Math.atan2(sEy - midY, sEx - midX);
        ctx.fillStyle = isHovered ? '#fff' : conn.color;
        ctx.beginPath();
        ctx.moveTo(sEx, sEy);
        ctx.lineTo(sEx - ARROW_SZ * Math.cos(angle - Math.PI / 6), sEy - ARROW_SZ * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(sEx - ARROW_SZ * Math.cos(angle + Math.PI / 6), sEy - ARROW_SZ * Math.sin(angle + Math.PI / 6));
        ctx.closePath(); ctx.fill();

        // Cardinality
        ctx.font = '600 10px Inter, sans-serif';
        ctx.fillStyle = COLORS.cardText;
        const srcLabel = conn.type === 'foreign_key' ? '∞' : '—';
        const tgtLabel = conn.type === 'foreign_key' ? '1' : '—';
        ctx.fillText(srcLabel, sSx + (sEx > sSx ? 8 : -14), sSy - 6);
        ctx.fillText(tgtLabel, sEx + (sEx > sSx ? -14 : 8), sEy - 6);

        ctx.restore();
    }

    // ---- Dot grid ----
    function drawGrid() {
        const ctx = ERD.ctx, vp = ERD.viewport;
        const spacing = 30 * vp.scale;
        if (spacing < 5) return;
        ctx.fillStyle = COLORS.gridDot;
        const startX = -(vp.x * vp.scale) % spacing;
        const startY = -(vp.y * vp.scale) % spacing;
        for (let x = startX; x < ERD.canvas.width; x += spacing)
            for (let y = startY; y < ERD.canvas.height; y += spacing)
                ctx.fillRect(x, y, 1.2, 1.2);
    }

    // ---- Selection box ----
    let selBox = null;
    function drawSelectionBox() {
        if (!selBox) return;
        const ctx = ERD.ctx;
        const x1 = tx(Math.min(selBox.x1, selBox.x2));
        const y1 = ty(Math.min(selBox.y1, selBox.y2));
        const w = Math.abs(selBox.x2 - selBox.x1) * ERD.viewport.scale;
        const h = Math.abs(selBox.y2 - selBox.y1) * ERD.viewport.scale;
        ctx.fillStyle = COLORS.selBox;
        ctx.fillRect(x1, y1, w, h);
        ctx.strokeStyle = COLORS.selBorder;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(x1, y1, w, h);
        ctx.setLineDash([]);
    }

    // ---- Snap guide lines ----
    function drawSnapGuides() {
        if (!ERD.snapToGrid) return;
        const dragging = ERD.nodes.filter(n => n.dragging);
        if (dragging.length === 0) return;
        const ctx = ERD.ctx;
        ctx.strokeStyle = COLORS.snapLine;
        ctx.lineWidth = 0.5;
        ctx.setLineDash([4, 4]);
        dragging.forEach(n => {
            // Vertical guide
            const sx = tx(n.x);
            ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, ERD.canvas.height); ctx.stroke();
            // Horizontal guide
            const sy = ty(n.y);
            ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(ERD.canvas.width, sy); ctx.stroke();
        });
        ctx.setLineDash([]);
    }

    // ---- Minimap ----
    function drawMinimap() {
        if (!ERD.minimapCtx || ERD.nodes.length === 0) return;
        const mCtx = ERD.minimapCtx;
        const mW = ERD.minimapCanvas.width, mH = ERD.minimapCanvas.height;
        mCtx.clearRect(0, 0, mW, mH);
        mCtx.fillStyle = ERD.isDarkMode ? 'rgba(15,17,23,0.85)' : 'rgba(240,242,245,0.9)';
        mCtx.fillRect(0, 0, mW, mH);

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ERD.nodes.forEach(n => {
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + n.height);
        });
        const pad = 40;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        const dw = maxX - minX || 1, dh = maxY - minY || 1;
        const scale = Math.min(mW / dw, mH / dh);
        const offX = (mW - dw * scale) / 2, offY = (mH - dh * scale) / 2;

        ERD.nodes.forEach(n => {
            mCtx.fillStyle = ERD.selectedNodes.has(n) ? COLORS.selected : COLORS.highlight;
            mCtx.globalAlpha = 0.55;
            mCtx.fillRect(offX + (n.x - minX) * scale, offY + (n.y - minY) * scale, NODE_W * scale, n.height * scale);
        });
        mCtx.globalAlpha = 1;

        const vx = offX + (ERD.viewport.x - minX) * scale;
        const vy = offY + (ERD.viewport.y - minY) * scale;
        const vw = (ERD.canvas.width / ERD.viewport.scale) * scale;
        const vh = (ERD.canvas.height / ERD.viewport.scale) * scale;
        mCtx.strokeStyle = 'rgba(108,99,255,0.7)';
        mCtx.lineWidth = 1.5;
        mCtx.strokeRect(vx, vy, vw, vh);
    }

    // ---- Render loop ----
    function animate() {
        const ctx = ERD.ctx;
        ctx.clearRect(0, 0, ERD.canvas.width, ERD.canvas.height);
        ctx.fillStyle = COLORS.canvasBg;
        ctx.fillRect(0, 0, ERD.canvas.width, ERD.canvas.height);

        drawGrid();
        drawSnapGuides();
        ERD.connections.forEach(drawConnection);
        ERD.nodes.forEach(drawTable);
        drawSelectionBox();
        drawMinimap();

        requestAnimationFrame(animate);
    }

    // ---- Grid layout ----
    function arrangeGrid() {
        if (ERD.nodes.length === 0) return;
        const cols = Math.ceil(Math.sqrt(ERD.nodes.length));
        const maxRowH = [];
        ERD.nodes.forEach((node, i) => {
            const r = Math.floor(i / cols);
            node.height = nodeHeight(node);
            if (!maxRowH[r]) maxRowH[r] = 0;
            maxRowH[r] = Math.max(maxRowH[r], node.height);
        });
        ERD.nodes.forEach((node, i) => {
            const r = Math.floor(i / cols), c = i % cols;
            node.x = c * (NODE_W + GAP) + 50;
            let yOff = 50;
            for (let ri = 0; ri < r; ri++) yOff += (maxRowH[ri] || 0) + GAP;
            node.y = yOff;
        });
        fitAll();
    }

    // ---- Force-directed layout ----
    function forceLayout() {
        if (ERD.nodes.length === 0) return;
        const iterations = 120;
        const repulsion = 80000;
        const attraction = 0.004;
        const damping = 0.85;
        const centerX = 600, centerY = 400;

        // Init velocities
        ERD.nodes.forEach(n => { n.vx = 0; n.vy = 0; });

        // Random init positions around center
        ERD.nodes.forEach((n, i) => {
            const angle = (i / ERD.nodes.length) * Math.PI * 2;
            const radius = 200 + Math.random() * 200;
            n.x = centerX + Math.cos(angle) * radius;
            n.y = centerY + Math.sin(angle) * radius;
        });

        for (let iter = 0; iter < iterations; iter++) {
            // Repulsion between all nodes
            for (let i = 0; i < ERD.nodes.length; i++) {
                for (let j = i + 1; j < ERD.nodes.length; j++) {
                    const a = ERD.nodes[i], b = ERD.nodes[j];
                    let dx = b.x - a.x, dy = b.y - a.y;
                    let dist = Math.sqrt(dx * dx + dy * dy) || 1;
                    const force = repulsion / (dist * dist);
                    const fx = (dx / dist) * force, fy = (dy / dist) * force;
                    a.vx -= fx; a.vy -= fy;
                    b.vx += fx; b.vy += fy;
                }
            }

            // Attraction along connections
            ERD.connections.forEach(c => {
                if (!c.source || !c.target) return;
                let dx = c.target.x - c.source.x, dy = c.target.y - c.source.y;
                let dist = Math.sqrt(dx * dx + dy * dy) || 1;
                const force = dist * attraction;
                const fx = (dx / dist) * force, fy = (dy / dist) * force;
                c.source.vx += fx; c.source.vy += fy;
                c.target.vx -= fx; c.target.vy -= fy;
            });

            // Center gravity
            ERD.nodes.forEach(n => {
                n.vx += (centerX - n.x) * 0.0003;
                n.vy += (centerY - n.y) * 0.0003;
            });

            // Apply velocities
            ERD.nodes.forEach(n => {
                n.vx *= damping;
                n.vy *= damping;
                n.x += n.vx;
                n.y += n.vy;
                if (ERD.snapToGrid) { n.x = snapVal(n.x); n.y = snapVal(n.y); }
            });
        }

        fitAll();
    }

    function fitAll() {
        if (ERD.nodes.length === 0) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ERD.nodes.forEach(n => {
            n.height = nodeHeight(n);
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + n.height);
        });
        const pad = 80;
        const dw = maxX - minX + pad * 2, dh = maxY - minY + pad * 2;
        const scaleX = ERD.canvas.width / dw, scaleY = ERD.canvas.height / dh;
        ERD.viewport.scale = Math.min(scaleX, scaleY, 1.5) * 0.9;
        ERD.viewport.x = minX - pad + (dw - ERD.canvas.width / ERD.viewport.scale) / 2;
        ERD.viewport.y = minY - pad + (dh - ERD.canvas.height / ERD.viewport.scale) / 2;
    }

    function resetView() { ERD.viewport = { x: 0, y: 0, scale: 1, drag: null }; arrangeGrid(); }
    function zoomIn() { applyZoom(1.3, ERD.canvas.width / 2, ERD.canvas.height / 2); }
    function zoomOut() { applyZoom(0.7, ERD.canvas.width / 2, ERD.canvas.height / 2); }

    function applyZoom(factor, cx, cy) {
        const mx = itx(cx), my = ity(cy);
        const ns = Math.max(MIN_SCALE, Math.min(MAX_SCALE, ERD.viewport.scale * factor));
        const r = ns / ERD.viewport.scale;
        ERD.viewport.x = mx - (mx - ERD.viewport.x) / r;
        ERD.viewport.y = my - (my - ERD.viewport.y) / r;
        ERD.viewport.scale = ns;
    }

    // ---- Toggle helpers ----
    function fitSelection() {
        if (ERD.selectedNodes.size === 0) return fitAll();
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ERD.selectedNodes.forEach(n => {
            n.height = nodeHeight(n);
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + n.height);
        });
        const pad = 80;
        const dw = maxX - minX + pad * 2, dh = maxY - minY + pad * 2;
        const scaleX = ERD.canvas.width / dw, scaleY = ERD.canvas.height / dh;
        // Zoom limit 1.5x
        ERD.viewport.scale = Math.min(scaleX, scaleY, 1.5);
        ERD.viewport.x = minX - pad + (dw - ERD.canvas.width / ERD.viewport.scale) / 2;
        ERD.viewport.y = minY - pad + (dh - ERD.canvas.height / ERD.viewport.scale) / 2;
    }

    function toggleSnap() {
        ERD.snapToGrid = !ERD.snapToGrid;
        const el = document.getElementById('snapIndicator');
        if (el) el.classList.toggle('active', ERD.snapToGrid);
        if (ERD.snapToGrid) {
            ERD.nodes.forEach(n => { n.x = snapVal(n.x); n.y = snapVal(n.y); });
        }
    }

    function toggleCollapse(node) {
        node.collapsed = !node.collapsed;
        node.height = nodeHeight(node);
    }

    // ---- Selection ----
    function selectAll() {
        ERD.nodes.forEach(n => ERD.selectedNodes.add(n));
        updateSelectionUI();
    }
    function clearSelection() {
        ERD.selectedNodes.clear();
        updateSelectionUI();
    }
    function updateSelectionUI() {
        const el = document.getElementById('selectionCount');
        if (!el) return;
        const count = ERD.selectedNodes.size;
        el.textContent = `${count} selected`;
        el.classList.toggle('visible', count > 0);
    }

    // ---- Editing ----
    function addTable(name, columns, types) {
        pushHistory();
        const node = {
            name, columns: columns || [], types: types || {},
            columnConnections: {}, collapsed: false,
            height: HEADER_H + 8 + (columns || []).length * COL_H + 12,
            x: ERD.viewport.x + ERD.canvas.width / ERD.viewport.scale / 2 - NODE_W / 2,
            y: ERD.viewport.y + ERD.canvas.height / ERD.viewport.scale / 2 - 50,
            dragging: false,
        };
        if (ERD.snapToGrid) { node.x = snapVal(node.x); node.y = snapVal(node.y); }
        ERD.nodes.push(node);
        updateStats();
        return node;
    }

    function editTable(node, newName, newColor) {
        pushHistory();
        if (newName) node.name = newName;
        if (newColor !== undefined) node.color = newColor;
    }

    function deleteTable(node) {
        pushHistory();
        ERD.connections = ERD.connections.filter(c => c.source !== node && c.target !== node);
        ERD.nodes = ERD.nodes.filter(n => n !== node);
        ERD.selectedNodes.delete(node);
        if (ERD.highlightedNode === node) ERD.highlightedNode = null;
        updateStats();
    }

    function deleteSelected() {
        if (ERD.selectedNodes.size === 0) return;
        pushHistory();
        const toDelete = new Set(ERD.selectedNodes);
        ERD.connections = ERD.connections.filter(c => !toDelete.has(c.source) && !toDelete.has(c.target));
        ERD.nodes = ERD.nodes.filter(n => !toDelete.has(n));
        ERD.selectedNodes.clear();
        if (toDelete.has(ERD.highlightedNode)) ERD.highlightedNode = null;
        updateSelectionUI();
        updateStats();
    }

    function addColumn(node, colName, colType) {
        pushHistory();
        node.columns.push(colName);
        if (colType) node.types[colName] = colType;
        node.height = nodeHeight(node);
    }

    function editColumn(node, oldName, newName, newType) {
        pushHistory();
        const idx = node.columns.indexOf(oldName);
        if (idx >= 0) {
            node.columns[idx] = newName;
            if (node.types[oldName]) { delete node.types[oldName]; }
            if (newType) node.types[newName] = newType;
            // Update connections
            ERD.connections.forEach(c => {
                if (c.column === oldName && (c.source === node || c.target === node)) c.column = newName;
            });
        }
    }

    function deleteColumn(node, colName) {
        pushHistory();
        node.columns = node.columns.filter(c => c !== colName);
        delete node.types[colName];
        delete node.columnConnections[colName];
        ERD.connections = ERD.connections.filter(c =>
            !(c.column === colName && (c.source === node || c.target === node))
        );
        node.height = nodeHeight(node);
    }

    function addRelationship(srcNode, tgtNode, fkCol, pkCol, type) {
        pushHistory();
        const color = CONNECTION_COLORS[type] || CONNECTION_COLORS.default;
        const conn = { source: srcNode, target: tgtNode, column: fkCol, type, color };
        ERD.connections.push(conn);
        // Track on nodes
        [fkCol, pkCol].forEach(col => {
            if (!col) return;
            [srcNode, tgtNode].forEach(n => {
                if (n.columns.includes(col)) {
                    if (!n.columnConnections[col]) n.columnConnections[col] = [];
                    n.columnConnections[col].push({ type });
                }
            });
        });
        updateStats();
    }

    function deleteRelationship(conn) {
        pushHistory();
        ERD.connections = ERD.connections.filter(c => c !== conn);
        rebuildColumnConnections();
        updateStats();
    }

    function rebuildColumnConnections() {
        ERD.nodes.forEach(n => { n.columnConnections = {}; });
        ERD.connections.forEach(rel => {
            [rel.column].forEach(colName => {
                if (!colName) return;
                [rel.source, rel.target].forEach(node => {
                    if (node && node.columns.includes(colName)) {
                        if (!node.columnConnections[colName]) node.columnConnections[colName] = [];
                        node.columnConnections[colName].push(rel);
                    }
                });
            });
        });
    }

    // ---- History (undo/redo) ----
    function pushHistory() {
        const state = getState();
        ERD.history = ERD.history.slice(0, ERD.historyIndex + 1);
        ERD.history.push(state);
        if (ERD.history.length > ERD.maxHistory) ERD.history.shift();
        ERD.historyIndex = ERD.history.length - 1;
    }

    function undo() {
        if (ERD.historyIndex <= 0) return;
        ERD.historyIndex--;
        loadState(ERD.history[ERD.historyIndex]);
    }

    function redo() {
        if (ERD.historyIndex >= ERD.history.length - 1) return;
        ERD.historyIndex++;
        loadState(ERD.history[ERD.historyIndex]);
    }

    function getState() {
        return JSON.parse(JSON.stringify({
            nodes: ERD.nodes.map(n => ({
                name: n.name, columns: n.columns, types: n.types,
                x: n.x, y: n.y, collapsed: n.collapsed, color: n.color,
            })),
            connections: ERD.connections.map(c => ({
                source: c.source.name, target: c.target.name,
                column: c.column, type: c.type,
            })),
        }));
    }

    function loadState(state) {
        if (!state) return;
        ERD.selectedNodes.clear();
        ERD.highlightedNode = null;
        const tables = {};
        state.nodes.forEach(n => {
            tables[n.name] = { columns: n.columns, types: n.types, row_count: null };
        });
        buildGraph(tables, state.connections.map(c => ({
            source: c.source, target: c.target, fk_col: c.column, pk_col: c.column, type: c.type,
        })));
        // Restore positions and states
        state.nodes.forEach(sn => {
            const node = ERD.nodes.find(n => n.name === sn.name);
            if (node) { node.x = sn.x; node.y = sn.y; node.collapsed = sn.collapsed; node.color = sn.color; }
        });
    }

    // ---- Save/Load ----
    function saveToLocalStorage() {
        try {
            const state = getState();
            localStorage.setItem('erd_builder_state', JSON.stringify(state));
            return true;
        } catch (e) { return false; }
    }

    function loadFromLocalStorage() {
        try {
            const raw = localStorage.getItem('erd_builder_state');
            if (!raw) return false;
            const state = JSON.parse(raw);
            loadState(state);
            return true;
        } catch (e) { return false; }
    }

    // ---- Export PNG ----
    function exportPNG() {
        if (ERD.nodes.length === 0) return;
        const offscreen = document.createElement('canvas');
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ERD.nodes.forEach(n => {
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + n.height);
        });
        const pad = 60;
        const w = maxX - minX + pad * 2, h = maxY - minY + pad * 2;
        offscreen.width = w * 2; offscreen.height = h * 2;
        const oCtx = offscreen.getContext('2d');
        oCtx.scale(2, 2);
        oCtx.fillStyle = COLORS.canvasBg;
        oCtx.fillRect(0, 0, w, h);

        const origCtx = ERD.ctx, origVP = { ...ERD.viewport };
        ERD.ctx = oCtx;
        ERD.viewport = { x: minX - pad, y: minY - pad, scale: 1, drag: null };
        ERD.connections.forEach(drawConnection);
        ERD.nodes.forEach(drawTable);
        ERD.ctx = origCtx;
        ERD.viewport = origVP;

        const link = document.createElement('a');
        link.download = 'erd-diagram.png';
        link.href = offscreen.toDataURL('image/png');
        link.click();
    }

    // ---- Export SVG ----
    function exportSVG() {
        if (ERD.nodes.length === 0) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ERD.nodes.forEach(n => {
            n.height = nodeHeight(n);
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + n.height);
        });
        const pad = 40;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        const w = maxX - minX, h = maxY - minY;

        let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">\n`;
        svg += `<rect width="${w}" height="${h}" fill="${COLORS.canvasBg}"/>\n`;
        svg += `<style>text{font-family:Inter,sans-serif}</style>\n`;

        // Connections
        ERD.connections.forEach(c => {
            if (!c.source || !c.target) return;
            const { sx, sy, ex, ey } = getConnectionPoints(c.source, c.target);
            const rsx = sx - minX, rsy = sy - minY, rex = ex - minX, rey = ey - minY;
            const midX = (rsx + rex) / 2, midY = (rsy + rey) / 2;
            const dash = c.type === 'column_match' ? ' stroke-dasharray="6,4"' : '';
            if (Math.abs(rex - rsx) > Math.abs(rey - rsy)) {
                svg += `<path d="M${rsx},${rsy} C${midX},${rsy} ${midX},${rey} ${rex},${rey}" fill="none" stroke="${c.color}" stroke-width="1.8"${dash}/>\n`;
            } else {
                svg += `<path d="M${rsx},${rsy} C${rsx},${midY} ${rex},${midY} ${rex},${rey}" fill="none" stroke="${c.color}" stroke-width="1.8"${dash}/>\n`;
            }
        });

        // Nodes
        ERD.nodes.forEach(n => {
            const rx = n.x - minX, ry = n.y - minY;
            svg += `<rect x="${rx}" y="${ry}" width="${NODE_W}" height="${n.height}" rx="${CARD_RADIUS}" fill="${COLORS.nodeBg}" stroke="${COLORS.nodeBorder}"/>\n`;
            svg += `<rect x="${rx}" y="${ry}" width="${NODE_W}" height="${HEADER_H}" rx="${CARD_RADIUS}" fill="${n.color || COLORS.nodeHeader}"/>\n`;
            svg += `<rect x="${rx}" y="${ry + HEADER_H - 8}" width="${NODE_W}" height="8" fill="${n.color || COLORS.nodeHeader}"/>\n`;
            svg += `<text x="${rx + NODE_PAD}" y="${ry + 26}" fill="${COLORS.nodeTitle}" font-size="13" font-weight="bold">${escapeXml(n.name)}</text>\n`;
            if (!n.collapsed) {
                n.columns.forEach((col, i) => {
                    const cy = ry + HEADER_H + 8 + i * COL_H + 10;
                    svg += `<text x="${rx + NODE_PAD + 4}" y="${cy}" fill="${COLORS.colText}" font-size="12">${escapeXml(col)}</text>\n`;
                    if (n.types && n.types[col]) {
                        svg += `<text x="${rx + NODE_W - NODE_PAD}" y="${cy}" fill="${COLORS.colType}" font-size="10" text-anchor="end">${escapeXml(n.types[col])}</text>\n`;
                    }
                });
            }
        });

        svg += `</svg>`;
        const blob = new Blob([svg], { type: 'image/svg+xml' });
        const link = document.createElement('a');
        link.download = 'erd-diagram.svg';
        link.href = URL.createObjectURL(blob);
        link.click();
    }

    function escapeXml(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

    // ---- Export SQL DDL ----
    function exportSQL() {
        if (ERD.nodes.length === 0) return '';
        let sql = '-- Generated by ERD Builder\n\n';
        ERD.nodes.forEach(n => {
            sql += `CREATE TABLE ${n.name} (\n`;
            const lines = [];
            n.columns.forEach(col => {
                const type = (n.types && n.types[col]) || 'TEXT';
                let line = `  ${col} ${type}`;
                if (col.toLowerCase() === 'id') line += ' PRIMARY KEY';
                // Check for FK
                const fk = ERD.connections.find(c => c.source === n && c.column === col && c.type === 'foreign_key');
                if (fk) line += ` REFERENCES ${fk.target.name}(id)`;
                lines.push(line);
            });
            sql += lines.join(',\n') + '\n);\n\n';
        });
        return sql;
    }

    // ---- Build graph ----
    function buildGraph(tables, relationships) {
        ERD.nodes = [];
        ERD.connections = [];
        ERD.selectedNodes.clear();
        ERD.highlightedNode = null;

        ERD.nodes = Object.entries(tables).map(([name, data]) => ({
            name,
            columns: data.columns || [],
            types: data.types || {},
            rowCount: data.row_count || null,
            columnConnections: {},
            collapsed: false,
            color: null,
            height: HEADER_H + 8 + (data.columns || []).length * COL_H + 12,
            x: 0, y: 0, dragging: false,
        }));

        relationships.forEach(rel => {
            const src = ERD.nodes.find(n => n.name === rel.source);
            const tgt = ERD.nodes.find(n => n.name === rel.target);
            if (!src || !tgt) return;
            const color = CONNECTION_COLORS[rel.type] || CONNECTION_COLORS.default;
            ERD.connections.push({ source: src, target: tgt, column: rel.fk_col, type: rel.type, color });

            [rel.fk_col, rel.pk_col].forEach(colName => {
                if (!colName) return;
                [src, tgt].forEach(node => {
                    if (node.columns.includes(colName)) {
                        if (!node.columnConnections[colName]) node.columnConnections[colName] = [];
                        node.columnConnections[colName].push(rel);
                    }
                });
            });
        });

        // Init history
        ERD.history = [getState()];
        ERD.historyIndex = 0;

        updateStats();
        updateSelectionUI();
    }

    function updateStats() {
        const el = document.getElementById('stats');
        if (el) el.innerHTML = `Tables: <span>${ERD.nodes.length}</span> | Connections: <span>${ERD.connections.length}</span>`;
    }

    // ---- Hit testing ----
    function getNodeAt(worldX, worldY) {
        for (let i = ERD.nodes.length - 1; i >= 0; i--) {
            const n = ERD.nodes[i];
            if (worldX > n.x && worldX < n.x + NODE_W && worldY > n.y && worldY < n.y + n.height) return n;
        }
        return null;
    }

    function getConnectionAt(worldX, worldY) {
        const threshold = 8;
        for (const conn of ERD.connections) {
            if (!conn.source || !conn.target) continue;
            const { sx, sy, ex, ey } = getConnectionPoints(conn.source, conn.target);
            const dist = pointToLineDistance(worldX, worldY, sx, sy, ex, ey);
            if (dist < threshold) return conn;
        }
        return null;
    }

    function pointToLineDistance(px, py, x1, y1, x2, y2) {
        const A = px - x1, B = py - y1, C = x2 - x1, D = y2 - y1;
        const dot = A * C + B * D, lenSq = C * C + D * D;
        let t = lenSq !== 0 ? Math.max(0, Math.min(1, dot / lenSq)) : 0;
        const projX = x1 + t * C, projY = y1 + t * D;
        return Math.sqrt((px - projX) ** 2 + (py - projY) ** 2);
    }

    function isHeaderClick(node, worldY) {
        return worldY < node.y + HEADER_H;
    }

    // ---- Input handling ----
    function attachInput() {
        const canvas = ERD.canvas;

        // Zoom
        canvas.addEventListener('wheel', e => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.12 : 0.88;
            const rect = canvas.getBoundingClientRect();
            applyZoom(factor, e.clientX - rect.left, e.clientY - rect.top);
        }, { passive: false });

        // Mouse down
        canvas.addEventListener('mousedown', e => {
            const rect = canvas.getBoundingClientRect();
            const cx = e.clientX - rect.left, cy = e.clientY - rect.top;

            // Middle-click = pan
            if (e.button === 1) {
                e.preventDefault();
                ERD.viewport.drag = { lastX: e.clientX, lastY: e.clientY, type: 'pan' };
                return;
            }

            if (e.button === 0) {
                const mx = itx(cx), my = ity(cy);
                const node = getNodeAt(mx, my);

                if (node) {
                    // Double-click header = collapse toggle
                    // (handled in dblclick)

                    if (e.shiftKey) {
                        // Shift+click = toggle selection
                        if (ERD.selectedNodes.has(node)) ERD.selectedNodes.delete(node);
                        else ERD.selectedNodes.add(node);
                        updateSelectionUI();
                        return;
                    }

                    // Click on header = highlight connections
                    if (isHeaderClick(node, my)) {
                        ERD.highlightedNode = ERD.highlightedNode === node ? null : node;
                    }

                    // Start drag
                    if (!ERD.selectedNodes.has(node)) {
                        if (!e.ctrlKey) ERD.selectedNodes.clear();
                        ERD.selectedNodes.add(node);
                        updateSelectionUI();
                    }

                    // All selected nodes drag together
                    ERD.selectedNodes.forEach(n => {
                        n.dragging = true;
                        n.ox = mx - n.x;
                        n.oy = my - n.y;
                    });

                    // Move clicked to top
                    const idx = ERD.nodes.indexOf(node);
                    if (idx >= 0) { ERD.nodes.splice(idx, 1); ERD.nodes.push(node); }
                    return;
                }

                // Click empty space
                if (e.shiftKey) {
                    // Start selection box
                    selBox = { x1: mx, y1: my, x2: mx, y2: my };
                } else {
                    if (!e.ctrlKey) { ERD.selectedNodes.clear(); updateSelectionUI(); }
                    ERD.highlightedNode = null;
                    ERD.viewport.drag = { lastX: e.clientX, lastY: e.clientY, type: 'pan' };
                }
            }
        });

        // Mouse move
        canvas.addEventListener('mousemove', e => {
            const rect = canvas.getBoundingClientRect();
            const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
            const mx = itx(cx), my = ity(cy);

            if (ERD.viewport.drag?.type === 'pan') {
                const dx = e.clientX - ERD.viewport.drag.lastX;
                const dy = e.clientY - ERD.viewport.drag.lastY;
                ERD.viewport.x -= dx / ERD.viewport.scale;
                ERD.viewport.y -= dy / ERD.viewport.scale;
                ERD.viewport.drag.lastX = e.clientX;
                ERD.viewport.drag.lastY = e.clientY;
                return;
            }

            if (selBox) {
                selBox.x2 = mx;
                selBox.y2 = my;
                const x1 = Math.min(selBox.x1, selBox.x2), y1 = Math.min(selBox.y1, selBox.y2);
                const x2 = Math.max(selBox.x1, selBox.x2), y2 = Math.max(selBox.y1, selBox.y2);
                ERD.selectedNodes.clear();
                ERD.nodes.forEach(n => {
                    if (n.x + NODE_W > x1 && n.x < x2 && n.y + n.height > y1 && n.y < y2) {
                        ERD.selectedNodes.add(n);
                    }
                });
                updateSelectionUI();
                return;
            }

            // Drag nodes
            let isDragging = false;
            ERD.nodes.forEach(n => {
                if (n.dragging) {
                    isDragging = true;
                    n.x = snapVal(mx - n.ox);
                    n.y = snapVal(my - n.oy);
                }
            });

            if (!isDragging) {
                // Hover detection
                ERD.hoveredNode = getNodeAt(mx, my);
                ERD.hoveredConnection = !ERD.hoveredNode ? getConnectionAt(mx, my) : null;

                // Tooltip updates
                updateTooltip(e.clientX, e.clientY, mx, my);
            }
        });

        // Mouse up
        canvas.addEventListener('mouseup', e => {
            const wasDragging = ERD.nodes.some(n => n.dragging);
            if (wasDragging) {
                pushHistory();
                ERD.saveToLocalStorage();
            }
            ERD.viewport.drag = null;
            ERD.nodes.forEach(n => n.dragging = false);
            if (selBox) { selBox = null; }
        });

        canvas.addEventListener('mouseleave', () => {
            ERD.viewport.drag = null;
            ERD.nodes.forEach(n => n.dragging = false);
            selBox = null;
            hideTooltip();
        });

        // Double-click = collapse toggle
        canvas.addEventListener('dblclick', e => {
            const rect = canvas.getBoundingClientRect();
            const mx = itx(e.clientX - rect.left), my = ity(e.clientY - rect.top);
            const node = getNodeAt(mx, my);
            if (node && isHeaderClick(node, my)) {
                toggleCollapse(node);
            }
        });

        // Right-click = context menu
        canvas.addEventListener('contextmenu', e => {
            e.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const mx = itx(e.clientX - rect.left), my = ity(e.clientY - rect.top);
            const node = getNodeAt(mx, my);
            const conn = !node ? getConnectionAt(mx, my) : null;

            if (window.showContextMenu) {
                window.showContextMenu(e.clientX, e.clientY, node, conn, mx, my);
            }
        });

        // Keyboard
        document.addEventListener('keydown', e => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

            if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); return; }
            if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); redo(); return; }
            if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); selectAll(); return; }
            if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveToLocalStorage(); return; }

            switch (e.key) {
                case 'r': resetView(); break;
                case 'f': fitAll(); break;
                case 'g': toggleSnap(); break;
                case '=': case '+': e.preventDefault(); zoomIn(); break;
                case '-': e.preventDefault(); zoomOut(); break;
                case 'Delete': case 'Backspace': deleteSelected(); break;
                case 'Escape': clearSelection(); ERD.highlightedNode = null; break;
            }
        });
    }

    // ---- Tooltip ----
    function updateTooltip(screenX, screenY, worldX, worldY) {
        const ttEl = document.getElementById('canvasTooltip');
        if (!ttEl) return;

        if (ERD.hoveredConnection) {
            const c = ERD.hoveredConnection;
            ttEl.innerHTML = `
        <div class="tt-label">${c.type === 'foreign_key' ? 'Foreign Key' : 'Column Match'}</div>
        <div class="tt-value">${c.source.name}.${c.column} → ${c.target.name}</div>
        <div class="tt-type">${c.type.toUpperCase()}</div>
      `;
            ttEl.style.left = (screenX + 14) + 'px';
            ttEl.style.top = (screenY + 14) + 'px';
            ttEl.classList.add('visible');
        } else if (ERD.hoveredNode) {
            const n = ERD.hoveredNode;
            const connCount = ERD.connections.filter(c => c.source === n || c.target === n).length;
            ttEl.innerHTML = `
        <div class="tt-value">${n.name}</div>
        <div class="tt-label">${n.columns.length} columns · ${connCount} connections</div>
      `;
            ttEl.style.left = (screenX + 14) + 'px';
            ttEl.style.top = (screenY + 14) + 'px';
            ttEl.classList.add('visible');
        } else {
            hideTooltip();
        }
    }

    function hideTooltip() {
        const ttEl = document.getElementById('canvasTooltip');
        if (ttEl) ttEl.classList.remove('visible');
    }

})();
