/* ======================================================================
   ERD BUILDER — Application Logic v2
   UI bindings, modals, context menus, save/load, theme toggle.
   ====================================================================== */

(function () {
    'use strict';

    document.addEventListener('DOMContentLoaded', () => {
        ERD.init();
        attachUI();
        autoLoad();
    });

    // ---- UI Bindings ----
    function attachUI() {
        // Primary actions
        bind('btnAnalyze', 'click', analyzeFolder);
        bind('btnConnectDB', 'click', connectDB);
        bind('btnParse', 'click', parseSchema);
        bind('btnReset', 'click', () => ERD.resetView());
        bind('btnFit', 'click', () => ERD.fitAll());
        document.addEventListener('keydown', e => {
            if (e.key === 'F' && e.shiftKey) ERD.fitSelection();
            else if (e.key === 'f' && !e.ctrlKey && !e.metaKey && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') ERD.fitAll();
        });
        bind('btnTestData', 'click', loadTestData);
        bind('btnExportPNG', 'click', () => { ERD.exportPNG(); showStatus('PNG exported', 'success'); });
        bind('btnExportSVG', 'click', () => { ERD.exportSVG(); showStatus('SVG exported', 'success'); });
        bind('btnExportSQL', 'click', exportSQLFile);
        bind('btnAddTable', 'click', () => openAddTableModal());
        bind('btnSave', 'click', () => { ERD.saveToLocalStorage(); showStatus('Saved to browser', 'success'); });
        bind('btnLoad', 'click', () => { if (ERD.loadFromLocalStorage()) { ERD.fitAll(); showStatus('Loaded from browser', 'success'); } else showStatus('No saved diagram found', 'error'); });
        bind('btnSaveJSON', 'click', exportJSON);
        bind('btnLoadJSON', 'click', () => document.getElementById('jsonFileInput')?.click());
        bind('btnUndo', 'click', () => ERD.undo());
        bind('btnRedo', 'click', () => ERD.redo());
        bind('btnForceLayout', 'click', () => { ERD.forceLayout(); showStatus('Force layout applied', 'success'); });

        // Canvas controls
        bind('btnZoomIn', 'click', () => ERD.zoomIn());
        bind('btnZoomOut', 'click', () => ERD.zoomOut());
        bind('btnFitCanvas', 'click', () => ERD.fitAll());
        bind('snapIndicator', 'click', () => ERD.toggleSnap());

        // Theme
        bind('themeToggle', 'click', toggleTheme);

        // Search
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.addEventListener('input', e => { ERD.searchQuery = e.target.value.trim(); });

        // File input label (Files)
        const fileInput = document.getElementById('folderInput');
        if (fileInput) fileInput.addEventListener('change', () => {
            const label = fileInput.nextElementSibling.querySelector('.file-input-text');
            if (label && fileInput.files.length > 0) {
                const allowed = ['.csv', '.xlsx', '.xls', '.json', '.parquet', '.pdf', '.docx'];
                const count = Array.from(fileInput.files).filter(f => allowed.some(ext => f.name.toLowerCase().endsWith(ext))).length;
                label.textContent = `${count} file${count !== 1 ? 's' : ''} selected`;
            }
        });

        // File input label (Folder)
        const folderDirInput = document.getElementById('folderDirInput');
        if (folderDirInput) folderDirInput.addEventListener('change', () => {
            const label = folderDirInput.nextElementSibling.querySelector('.file-input-text');
            if (label && folderDirInput.files.length > 0) {
                const allowed = ['.csv', '.xlsx', '.xls', '.json', '.parquet', '.pdf', '.docx'];
                const count = Array.from(folderDirInput.files).filter(f => allowed.some(ext => f.name.toLowerCase().endsWith(ext))).length;
                label.textContent = `${count} file${count !== 1 ? 's' : ''} found in folder`;
            }
        });

        // JSON file import
        const jsonInput = document.getElementById('jsonFileInput');
        if (jsonInput) jsonInput.addEventListener('change', importJSON);

        // Close modals on overlay click / Escape
        document.querySelectorAll('.modal-overlay').forEach(overlay => {
            overlay.addEventListener('click', e => { if (e.target === overlay) closeAllModals(); });
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeAllModals(); hideContextMenu(); } });

        // Close context menu on click outside
        document.addEventListener('click', e => {
            if (!e.target.closest('.context-menu')) hideContextMenu();
        });

        // Expose global context menu handler for canvas.js
        window.showContextMenu = showContextMenu;
    }

    function bind(id, event, fn) { document.getElementById(id)?.addEventListener(event, fn); }

    // ---- Status ----
    function showStatus(msg, type = 'info') {
        const el = document.getElementById('statusBar');
        if (!el) return;
        el.textContent = msg;
        el.className = `status-bar visible ${type}`;
        clearTimeout(el._timer);
        el._timer = setTimeout(() => el.classList.remove('visible'), 5000);
    }

    // ---- Theme ----
    function toggleTheme() {
        const html = document.documentElement;
        const isDark = html.getAttribute('data-theme') !== 'light';
        html.setAttribute('data-theme', isDark ? 'light' : 'dark');
        ERD.isDarkMode = !isDark;
        // Update canvas colors
        if (typeof ERD.init === 'function') {
            // Trigger color update in canvas.js
            const updateColors = () => {
                const dark = ERD.isDarkMode;
                // Colors are automatically read via CSS vars and the canvas module's internal state
            };
        }
        // Re-read colors from the module
        const event = new CustomEvent('themeChanged', { detail: { dark: !isDark } });
        window.dispatchEvent(event);
        const btn = document.getElementById('themeToggle');
        if (btn) btn.textContent = isDark ? '☀️' : '🌙';
    }

    // ---- Auto-save/load ----
    function autoLoad() {
        const saved = localStorage.getItem('erd_builder_state');
        if (saved) {
            try {
                ERD.loadFromLocalStorage();
                ERD.fitAll();
                showStatus('Restored previous session', 'info');
            } catch (e) { /* ignore */ }
        }
    }

    // ---- Context Menu ----
    function showContextMenu(x, y, node, conn, worldX, worldY) {
        const menu = document.getElementById('contextMenu');
        if (!menu) return;

        let html = '';

        if (node) {
            html += menuItem('✏️', `Edit "${node.name}"`, () => openEditTableModal(node));
            html += menuItem('📝', 'Add Column', () => openAddColumnModal(node));
            html += menuItem('🎨', 'Change Color', () => openColorPicker(node));
            html += `<div class="context-menu-divider"></div>`;
            html += menuItem(node.collapsed ? '▶' : '▼', node.collapsed ? 'Expand' : 'Collapse', () => ERD.toggleCollapse(node));
            html += menuItem('🔗', 'Highlight Connections', () => { ERD.highlightedNode = ERD.highlightedNode === node ? null : node; });
            html += `<div class="context-menu-divider"></div>`;
            if (ERD.selectedNodes.size > 1) {
                html += menuItem('🔍', 'Fit Selection (Shift+F)', () => ERD.fitSelection());
                html += menuItem('🗑️', `Delete ${ERD.selectedNodes.size} Selected`, () => ERD.deleteSelected(), true);
            } else {
                html += menuItem('🔍', 'Fit Selection (Shift+F)', () => ERD.fitSelection());
                html += menuItem('🗑️', 'Delete Table', () => ERD.deleteTable(node), true);
            }
        } else if (conn) {
            html += menuItem('ℹ️', `${conn.source.name} → ${conn.target.name}`, null);
            html += menuItem('📋', `Column: ${conn.column}`, null);
            html += `<div class="context-menu-divider"></div>`;
            html += menuItem('🗑️', 'Delete Relationship', () => ERD.deleteRelationship(conn), true);
        } else {
            html += menuItem('➕', 'Add New Table', () => openAddTableModal());
            html += `<div class="context-menu-divider"></div>`;
            html += menuItem('📐', 'Grid Layout', () => ERD.arrangeGrid());
            html += menuItem('🌀', 'Force Layout', () => ERD.forceLayout());
            html += menuItem('🔲', 'Fit All', () => ERD.fitAll());
            html += `<div class="context-menu-divider"></div>`;
            html += menuItem('💾', 'Save Diagram', () => { ERD.saveToLocalStorage(); showStatus('Saved', 'success'); });
            html += menuItem('📥', 'Export PNG', () => ERD.exportPNG());
            html += menuItem('📐', 'Export SVG', () => ERD.exportSVG());
            html += menuItem('📄', 'Export SQL', () => exportSQLFile());
        }

        menu.innerHTML = html;
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
        menu.classList.add('visible');

        // Bind click handlers
        menu.querySelectorAll('.context-menu-item[data-action]').forEach(item => {
            item.addEventListener('click', () => {
                const idx = parseInt(item.dataset.action);
                if (menuActions[idx]) menuActions[idx]();
                hideContextMenu();
            });
        });
    }

    const menuActions = [];
    function menuItem(icon, label, action, danger = false) {
        const idx = menuActions.length;
        menuActions.push(action);
        const cls = danger ? 'context-menu-item danger' : 'context-menu-item';
        return `<div class="${cls}" data-action="${idx}"><span class="ctx-icon">${icon}</span>${label}</div>`;
    }

    function hideContextMenu() {
        const menu = document.getElementById('contextMenu');
        if (menu) { menu.classList.remove('visible'); menuActions.length = 0; }
    }

    // ---- Modals ----
    function openAddTableModal() {
        hideContextMenu();
        const overlay = document.getElementById('tableModal');
        if (!overlay) return;
        document.getElementById('modalTitle').textContent = 'Add Table';
        document.getElementById('tableNameInput').value = '';
        document.getElementById('tableColumnsInput').value = 'id INTEGER\n';
        overlay.dataset.mode = 'add';
        overlay.dataset.nodeName = '';
        overlay.classList.add('visible');
        document.getElementById('tableNameInput').focus();
    }

    function openEditTableModal(node) {
        hideContextMenu();
        const overlay = document.getElementById('tableModal');
        if (!overlay) return;
        document.getElementById('modalTitle').textContent = `Edit: ${node.name}`;
        document.getElementById('tableNameInput').value = node.name;
        const cols = node.columns.map(c => `${c} ${(node.types && node.types[c]) || 'TEXT'}`).join('\n');
        document.getElementById('tableColumnsInput').value = cols;
        overlay.dataset.mode = 'edit';
        overlay.dataset.nodeName = node.name;
        overlay.classList.add('visible');
    }

    function openAddColumnModal(node) {
        hideContextMenu();
        const overlay = document.getElementById('columnModal');
        if (!overlay) return;
        document.getElementById('colModalTitle').textContent = `Add Column to ${node.name}`;
        document.getElementById('colNameInput').value = '';
        document.getElementById('colTypeSelect').value = 'TEXT';
        overlay.dataset.nodeName = node.name;
        overlay.classList.add('visible');
        document.getElementById('colNameInput').focus();
    }

    function openColorPicker(node) {
        hideContextMenu();
        const colors = [
            null, '#2d3250', '#3a1f2e', '#1f3a2d', '#3a351f', '#1f2d3a',
            '#4a2040', '#204a30', '#40204a', '#204040', '#4a3520',
        ];
        const overlay = document.getElementById('colorModal');
        if (!overlay) return;
        document.getElementById('colorModalTitle').textContent = `Color: ${node.name}`;
        const grid = document.getElementById('colorGrid');
        grid.innerHTML = colors.map(c => {
            const bg = c || 'var(--bg-elevated)';
            const label = c ? '' : '✕';
            return `<div class="color-swatch" data-color="${c || ''}" style="background:${bg}">${label}</div>`;
        }).join('');

        grid.querySelectorAll('.color-swatch').forEach(swatch => {
            swatch.addEventListener('click', () => {
                const color = swatch.dataset.color || null;
                ERD.editTable(node, null, color);
                closeAllModals();
            });
        });

        overlay.classList.add('visible');
    }

    function closeAllModals() {
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('visible'));
    }

    // ---- Modal form handlers ----
    // Called from HTML onclick
    window.submitTableModal = function () {
        const overlay = document.getElementById('tableModal');
        const mode = overlay.dataset.mode;
        const name = document.getElementById('tableNameInput').value.trim();
        const colText = document.getElementById('tableColumnsInput').value.trim();

        if (!name) return showStatus('Table name is required', 'error');

        const columns = [], types = {};
        colText.split('\n').forEach(line => {
            const parts = line.trim().split(/\s+/);
            if (parts[0]) {
                columns.push(parts[0]);
                if (parts[1]) types[parts[0]] = parts[1].toUpperCase();
            }
        });

        if (mode === 'add') {
            ERD.addTable(name, columns, types);
            showStatus(`Table "${name}" created`, 'success');
        } else {
            const node = ERD.nodes.find(n => n.name === overlay.dataset.nodeName);
            if (node) {
                ERD.pushHistory();
                node.name = name;
                node.columns = columns;
                node.types = types;
                node.height = 40 + 8 + columns.length * 22 + 12;
                showStatus(`Table "${name}" updated`, 'success');
            }
        }
        closeAllModals();
        ERD.saveToLocalStorage();
    };

    window.submitColumnModal = function () {
        const overlay = document.getElementById('columnModal');
        const nodeName = overlay.dataset.nodeName;
        const colName = document.getElementById('colNameInput').value.trim();
        const colType = document.getElementById('colTypeSelect').value;

        if (!colName) return showStatus('Column name is required', 'error');

        const node = ERD.nodes.find(n => n.name === nodeName);
        if (node) {
            ERD.addColumn(node, colName, colType);
            showStatus(`Column "${colName}" added`, 'success');
        }
        closeAllModals();
        ERD.saveToLocalStorage();
    };

    // ---- Export SQL File ----
    function exportSQLFile() {
        const sql = ERD.exportSQL();
        if (!sql) return showStatus('No tables to export', 'error');
        const blob = new Blob([sql], { type: 'text/sql' });
        const link = document.createElement('a');
        link.download = 'erd-schema.sql';
        link.href = URL.createObjectURL(blob);
        link.click();
        showStatus('SQL exported', 'success');
    }

    // ---- Export/Import JSON ----
    function exportJSON() {
        const state = ERD.getState();
        const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.download = 'erd-diagram.json';
        link.href = URL.createObjectURL(blob);
        link.click();
        showStatus('JSON exported', 'success');
    }

    function importJSON(e) {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = evt => {
            try {
                const state = JSON.parse(evt.target.result);
                ERD.loadState(state);
                ERD.fitAll();
                showStatus(`Loaded ${ERD.nodes.length} tables from JSON`, 'success');
            } catch (err) {
                showStatus('Invalid JSON file', 'error');
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    }

    // ---- Test Data (10 tables) ----
    function loadTestData() {
        const tables = {
            departments: {
                columns: ['id', 'name', 'location', 'budget', 'manager_id'],
                types: { id: 'INTEGER', name: 'TEXT', location: 'TEXT', budget: 'INTEGER', manager_id: 'INTEGER' },
                row_count: 5
            },
            employees: {
                columns: ['id', 'first_name', 'last_name', 'email', 'department_id', 'role_id', 'hire_date', 'salary'],
                types: { id: 'INTEGER', first_name: 'TEXT', last_name: 'TEXT', email: 'TEXT', department_id: 'INTEGER', role_id: 'INTEGER', hire_date: 'DATE', salary: 'INTEGER' },
                row_count: 20
            },
            roles: {
                columns: ['id', 'title', 'level', 'min_salary', 'max_salary'],
                types: { id: 'INTEGER', title: 'TEXT', level: 'INTEGER', min_salary: 'INTEGER', max_salary: 'INTEGER' },
                row_count: 5
            },
            projects: {
                columns: ['id', 'name', 'department_id', 'budget', 'start_date', 'end_date', 'status'],
                types: { id: 'INTEGER', name: 'TEXT', department_id: 'INTEGER', budget: 'INTEGER', start_date: 'DATE', end_date: 'DATE', status: 'TEXT' },
                row_count: 7
            },
            project_assignments: {
                columns: ['id', 'project_id', 'employee_id', 'role', 'hours_allocated'],
                types: { id: 'INTEGER', project_id: 'INTEGER', employee_id: 'INTEGER', role: 'TEXT', hours_allocated: 'INTEGER' },
                row_count: 16
            },
            clients: {
                columns: ['id', 'company_name', 'contact_email', 'phone', 'industry', 'account_manager_id'],
                types: { id: 'INTEGER', company_name: 'TEXT', contact_email: 'TEXT', phone: 'TEXT', industry: 'TEXT', account_manager_id: 'INTEGER' },
                row_count: 5
            },
            orders: {
                columns: ['id', 'client_id', 'product_id', 'quantity', 'total_amount', 'order_date', 'status'],
                types: { id: 'INTEGER', client_id: 'INTEGER', product_id: 'INTEGER', quantity: 'INTEGER', total_amount: 'FLOAT', order_date: 'DATE', status: 'TEXT' },
                row_count: 8
            },
            products: {
                columns: ['id', 'name', 'category', 'price', 'stock_quantity', 'supplier_id'],
                types: { id: 'INTEGER', name: 'TEXT', category: 'TEXT', price: 'FLOAT', stock_quantity: 'INTEGER', supplier_id: 'INTEGER' },
                row_count: 5
            },
            suppliers: {
                columns: ['id', 'company_name', 'contact_email', 'phone', 'country', 'rating'],
                types: { id: 'INTEGER', company_name: 'TEXT', contact_email: 'TEXT', phone: 'TEXT', country: 'TEXT', rating: 'FLOAT' },
                row_count: 3
            },
            invoices: {
                columns: ['id', 'order_id', 'invoice_date', 'due_date', 'amount', 'paid', 'payment_method'],
                types: { id: 'INTEGER', order_id: 'INTEGER', invoice_date: 'DATE', due_date: 'DATE', amount: 'FLOAT', paid: 'BOOLEAN', payment_method: 'TEXT' },
                row_count: 6
            }
        };

        const relationships = [
            { source: 'employees', target: 'departments', fk_col: 'department_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'employees', target: 'roles', fk_col: 'role_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'departments', target: 'employees', fk_col: 'manager_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'projects', target: 'departments', fk_col: 'department_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'project_assignments', target: 'projects', fk_col: 'project_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'project_assignments', target: 'employees', fk_col: 'employee_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'orders', target: 'clients', fk_col: 'client_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'orders', target: 'products', fk_col: 'product_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'products', target: 'suppliers', fk_col: 'supplier_id', pk_col: 'id', type: 'foreign_key' },
            { source: 'invoices', target: 'orders', fk_col: 'order_id', pk_col: 'id', type: 'foreign_key' },
        ];

        ERD.buildGraph(tables, relationships);
        ERD.arrangeGrid();
        showStatus(`Loaded ${ERD.nodes.length} tables with ${ERD.connections.length} connections`, 'success');
    }

    // ---- Data Folder Analysis ----
    async function analyzeFolder() {
        const fileInput = document.getElementById('folderInput');
        const folderDirInput = document.getElementById('folderDirInput');

        const files1 = fileInput ? Array.from(fileInput.files) : [];
        const files2 = folderDirInput ? Array.from(folderDirInput.files) : [];
        const allFiles = [...files1, ...files2];

        if (!allFiles.length) return showStatus('Please select files or a folder', 'error');
        showStatus('Analyzing files…', 'info');
        try {
            const formData = new FormData();
            let fileCount = 0;
            const allowed = ['.csv', '.xlsx', '.xls', '.json', '.parquet', '.pdf', '.docx'];

            allFiles.forEach(f => {
                if (allowed.some(ext => f.name.toLowerCase().endsWith(ext))) {
                    formData.append('folder', f);
                    fileCount++;
                }
            });
            if (!fileCount) return showStatus('No supported data files found', 'error');
            const res = await fetch('/analyze-folder', { method: 'POST', body: formData });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error || `Error ${res.status}`); }
            const data = await res.json();
            if (data.error) throw new Error(data.error);
            ERD.buildGraph(data.tables, data.relationships);
            ERD.arrangeGrid();
            showStatus(`Loaded ${ERD.nodes.length} tables, ${ERD.connections.length} connections`, 'success');
        } catch (err) { showStatus(`Analysis failed: ${err.message}`, 'error'); }
    }

    // ---- Schema Parsing ----
    async function parseSchema() {
        const schema = document.getElementById('schemaInput').value.trim();
        if (!schema) return showStatus('Please paste a schema definition', 'error');
        showStatus('Parsing schema…', 'info');
        try {
            const res = await fetch('/parse-schema', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ schema }),
            });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error || `Error ${res.status}`); }
            const data = await res.json();
            if (data.error) throw new Error(data.error);
            ERD.buildGraph(data.tables, data.relationships);
            ERD.arrangeGrid();
            showStatus(`Parsed ${ERD.nodes.length} tables, ${ERD.connections.length} relationships`, 'success');
        } catch (err) { showStatus(`Parse failed: ${err.message}`, 'error'); }
    }

    // ---- Database Connection ----
    async function connectDB() {
        const fileInput = document.getElementById('dbInput');
        if (!fileInput.files.length) return showStatus('Please select a SQLite database file', 'error');
        showStatus('Introspecting database…', 'info');

        try {
            const formData = new FormData();
            formData.append('db_file', fileInput.files[0]);

            const res = await fetch('/introspect-db', { method: 'POST', body: formData });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error || `Error ${res.status}`); }

            const data = await res.json();
            if (data.error) throw new Error(data.error);

            ERD.buildGraph(data.tables, data.relationships);
            ERD.arrangeGrid();
            showStatus(`Imported ${Object.keys(data.tables).length} tables from Database`, 'success');
        } catch (err) {
            showStatus(`DB Connection failed: ${err.message}`, 'error');
        }
    }

})();
