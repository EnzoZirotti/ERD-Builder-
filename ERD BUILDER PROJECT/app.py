from flask import Flask, render_template, request, jsonify
import pandas as pd
import os
import re
import shutil
import json
from collections import defaultdict
from werkzeug.utils import secure_filename
from sqlalchemy import create_engine, inspect

# Optional imports for document support
try:
    import pypdf
except ImportError:
    pypdf = None
try:
    import docx
except ImportError:
    docx = None

app = Flask(__name__)
app.config['UPLOAD_FOLDER'] = 'uploads'

# ---------------------------------------------------------------------------
# Data Analyzer (Supports CSV, Excel, JSON, Parquet, PDF, Docx)
# ---------------------------------------------------------------------------
class DataAnalyzer:
    """Reads various file formats, detects schema + data types,
    and infers relationships between tables."""

    SAMPLE_ROWS = 100  # rows to sample for type inference

    def __init__(self):
        self.tables = {}
        self.relationships = []

    def analyze_folder(self, folder_path):
        self.tables.clear()
        self.relationships.clear()

        if not os.path.exists(folder_path):
            return False, f"Folder not found: {folder_path}"

        found_files = False
        for root, _, files in os.walk(folder_path):
            for file in files:
                ext = file.rsplit('.', 1)[-1].lower() if '.' in file else ''
                full_path = os.path.join(root, file)

                try:
                    if ext == 'csv':
                        self._read_csv(full_path, file)
                        found_files = True
                    elif ext in ['xlsx', 'xls']:
                        self._read_excel(full_path, file)
                        found_files = True
                    elif ext == 'json':
                        self._read_json(full_path, file)
                        found_files = True
                    elif ext == 'parquet':
                        self._read_parquet(full_path, file)
                        found_files = True
                    elif ext == 'pdf':
                        self._read_pdf(full_path, file)
                        found_files = True
                    elif ext == 'docx':
                        self._read_docx(full_path, file)
                        found_files = True
                except Exception as e:
                    print(f"Error reading {file}: {e}")
                    pass

        if not self.tables:
            return False, "No valid data files found (CSV, Excel, JSON, Parquet)"

        self._detect_relationships()
        return True, {'tables': self.tables, 'relationships': self.relationships}

    # ---- Readers ----------------------------------------------------------
    def _get_table_name(self, filename, suffix=''):
        base = os.path.splitext(filename)[0]
        base = re.sub(r'_\d{14}$', '', base)  # Remove timestamps
        if suffix:
            base = f"{base}_{suffix}"
        return base

    def _read_csv(self, path, filename):
        """Try multiple encodings to handle UTF-8, UTF-16, Latin-1, etc."""
        encodings = ['utf-8-sig', 'utf-16', 'latin-1', 'cp1252']
        last_error = None
        for encoding in encodings:
            try:
                df = pd.read_csv(path, nrows=self.SAMPLE_ROWS, encoding=encoding)
                self._add_table(self._get_table_name(filename), df)
                return
            except (UnicodeDecodeError, Exception) as e:
                last_error = e
                continue
        raise ValueError(f"Could not decode {filename} with any known encoding: {last_error}")

    def _read_excel(self, path, filename):
        """Read all sheets, stripping BOM/whitespace from column names."""
        xls = pd.read_excel(path, sheet_name=None, nrows=self.SAMPLE_ROWS)
        base_name = self._get_table_name(filename)
        for sheet_name, df in xls.items():
            if len(xls) == 1 and sheet_name.startswith('Sheet'):
                tbl_name = base_name
            else:
                tbl_name = f"{base_name}_{sheet_name}"
            self._add_table(tbl_name, df)

    def _read_json(self, path, filename):
        try:
            df = pd.read_json(path)
            self._add_table(self._get_table_name(filename), df)
        except ValueError:
            pass

    def _read_parquet(self, path, filename):
        df = pd.read_parquet(path)
        if len(df) > self.SAMPLE_ROWS:
            df = df.head(self.SAMPLE_ROWS)
        self._add_table(self._get_table_name(filename), df)

    def _read_pdf(self, path, filename):
        if not pypdf:
            return
        try:
            reader = pypdf.PdfReader(path)
            tbl_name = self._get_table_name(filename)
            self.tables[re.sub(r'[^a-zA-Z0-9_]', '_', tbl_name)] = {
                'columns': ['filename', 'pages', 'preview'],
                'types': {'filename': 'TEXT', 'pages': 'INTEGER', 'preview': 'TEXT'},
                'row_count': 1
            }
        except Exception:
            pass

    def _read_docx(self, path, filename):
        if not docx:
            return
        try:
            doc = docx.Document(path)
            tbl_name = self._get_table_name(filename)
            self.tables[re.sub(r'[^a-zA-Z0-9_]', '_', tbl_name)] = {
                'columns': ['filename', 'paragraphs', 'preview'],
                'types': {'filename': 'TEXT', 'paragraphs': 'INTEGER', 'preview': 'TEXT'},
                'row_count': 1
            }
        except Exception:
            pass

    def _add_table(self, name, df):
        # Strip BOM characters and whitespace from ALL column names before anything else.
        # UTF-16/Excel files often embed \ufeff in the first column name, breaking
        # every downstream string comparison in relationship detection.
        df.columns = (
            df.columns
            .str.replace('\ufeff', '', regex=False)  # BOM
            .str.replace('\u200b', '', regex=False)  # zero-width space
            .str.strip()
        )

        # Normalize table name
        name = re.sub(r'[^a-zA-Z0-9_]', '_', name)

        self.tables[name] = {
            'columns': list(df.columns),
            'types': self._infer_types(df),
            'row_count': len(df)
        }

    # ---- Type Inference ---------------------------------------------------
    @staticmethod
    def _infer_types(df):
        type_map = {}
        for col in df.columns:
            series = df[col].dropna()
            if series.empty:
                type_map[col] = 'TEXT'
                continue

            # Try integer
            try:
                as_int = pd.to_numeric(series, errors='coerce')
                if as_int.notna().all() and (as_int == as_int.astype(int)).all():
                    type_map[col] = 'INTEGER'
                    continue
            except (ValueError, TypeError):
                pass

            # Try float
            try:
                as_float = pd.to_numeric(series, errors='coerce')
                if as_float.notna().all():
                    type_map[col] = 'FLOAT'
                    continue
            except (ValueError, TypeError):
                pass

            # Try boolean
            if set(series.astype(str).str.lower().unique()) <= {'true', 'false', '1', '0', 'yes', 'no'}:
                type_map[col] = 'BOOLEAN'
                continue

            # Try date
            try:
                pd.to_datetime(series, format='mixed', dayfirst=False)
                type_map[col] = 'DATE'
                continue
            except (ValueError, TypeError):
                pass

            type_map[col] = 'TEXT'
        return type_map

    # ---- Relationship Detection -------------------------------------------
    def _detect_relationships(self):
        # Build a lowercase lookup: normalized_table_name -> original_table_name
        table_names = {name.lower(): name for name in self.tables.keys()}

        # --- Pass 1: Foreign key naming convention ---
        # Look for columns ending in _id / Id / ID and try to match the prefix
        # to a known table name (with basic plural/singular handling).
        for table, data in self.tables.items():
            for col in data['columns']:
                col_lower = col.lower().strip()

                # Skip the table's own primary key
                if col_lower in ('id', f"{table.lower()}_id"):
                    continue

                match = re.match(r'^(.+?)_?id$', col_lower, re.IGNORECASE)
                if not match:
                    continue

                base_name = match.group(1).rstrip('_')

                # Build candidate table names from the FK prefix
                candidates = [
                    base_name,
                    base_name + 's',
                    base_name + 'es',
                    base_name.rstrip('s'),
                    base_name.rstrip('es'),
                ]

                for candidate in candidates:
                    if candidate in table_names:
                        ref_table = table_names[candidate]
                        ref_cols_lower = [c.lower() for c in self.tables[ref_table]['columns']]
                        if 'id' in ref_cols_lower:
                            self._add_rel(table, ref_table, col, 'id', 'foreign_key')
                        break  # stop after first match regardless

        # --- Pass 2: Shared column names ---
        # Any non-trivial column name shared across 2+ tables is a likely join key.
        # We intentionally do NOT cap at 5 — if CaseNumber appears in 6 tables,
        # all 6 should be connected. We only skip truly generic column names.
        EXCLUDED_COLS = {
            'id', 'name', 'type', 'status', 'created_at', 'updated_at',
            'description', 'notes', 'date', 'value', 'code', 'comment',
            'title', 'address', 'email', 'phone', 'flag', 'active',
            'created', 'updated', 'modified', 'deleted', 'enabled',
        }

        column_map = defaultdict(list)
        for table, data in self.tables.items():
            for col in data['columns']:
                normalized = col.lower().strip()
                if normalized not in EXCLUDED_COLS:
                    column_map[normalized].append((table, col))

        for normalized_col, pairs in column_map.items():
            if len(pairs) < 2:
                continue
            # When a column appears in many tables (e.g. CaseNumber across 6 CSVs),
            # connect every pair — this is the primary key/join column pattern.
            for i in range(len(pairs)):
                for j in range(i + 1, len(pairs)):
                    t1, c1 = pairs[i]
                    t2, c2 = pairs[j]
                    self._add_rel(t1, t2, c1, c2, 'column_match')

    def _add_rel(self, t1, t2, c1, c2, rel_type):
        if not self._relationship_exists(t1, t2, c1, c2):
            self.relationships.append({
                'source': t1, 'target': t2,
                'fk_col': c1, 'pk_col': c2,
                'type': rel_type
            })

    def _relationship_exists(self, t1, t2, c1, c2):
        """Prevent exact duplicate edges only — same table pair AND same columns.

        Two tables CAN have multiple valid relationships via different columns
        (e.g. linked by both case_id AND CaseNumber). The old logic blocked
        the second relationship the moment any relationship between t1/t2 existed,
        silently dropping valid connections when 6+ files share multiple key columns.
        """
        for r in self.relationships:
            same_dir = (r['source'] == t1 and r['target'] == t2
                        and r['fk_col'] == c1 and r['pk_col'] == c2)
            rev_dir  = (r['source'] == t2 and r['target'] == t1
                        and r['fk_col'] == c2 and r['pk_col'] == c1)
            if same_dir or rev_dir:
                return True
        return False


# ---------------------------------------------------------------------------
# Database Introspector (SQLite)
# ---------------------------------------------------------------------------
class DatabaseIntrospector:
    """Uses SQLAlchemy to reverse-engineer schema from a live database connection."""

    def introspect(self, db_path):
        tables = {}
        relationships = []

        try:
            engine = create_engine(f"sqlite:///{db_path}")
            inspector = inspect(engine)

            for table_name in inspector.get_table_names():
                tables[table_name] = {
                    'columns': [],
                    'types': {},
                    'row_count': 0
                }

                for col in inspector.get_columns(table_name):
                    cname = col['name']
                    ctype = str(col['type'])
                    tables[table_name]['columns'].append(cname)
                    tables[table_name]['types'][cname] = ctype

                for fk in inspector.get_foreign_keys(table_name):
                    if fk['constrained_columns'] and fk['referred_columns']:
                        relationships.append({
                            'source': table_name,
                            'target': fk['referred_table'],
                            'fk_col': fk['constrained_columns'][0],
                            'pk_col': fk['referred_columns'][0],
                            'type': 'foreign_key'
                        })

            return {'tables': tables, 'relationships': relationships}

        except Exception as e:
            raise ValueError(f"Introspection error: {str(e)}")


# ---------------------------------------------------------------------------
# Schema Parser
# ---------------------------------------------------------------------------
class SchemaParser:
    """Parses custom schema DSL and SQL CREATE TABLE statements."""

    def __init__(self):
        self.tables = {}
        self.relationships = []

    def parse(self, schema_text):
        self.tables.clear()
        self.relationships.clear()
        try:
            if re.search(r'CREATE\s+TABLE', schema_text, re.IGNORECASE):
                self._parse_sql(schema_text)
            else:
                self._parse_custom(schema_text)
            self._detect_column_relationships()
            return {'tables': self.tables, 'relationships': self.relationships}
        except Exception as e:
            raise ValueError(f"Schema parsing error: {str(e)}")

    def _parse_sql(self, text):
        text = re.sub(r'--.*', '', text)
        text = re.sub(r'/\*.*?\*/', '', text, flags=re.DOTALL)
        header_pattern = re.compile(
            r'CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"\[]?(\w+)[`"\]]?\s*\(',
            re.IGNORECASE
        )
        for header in header_pattern.finditer(text):
            table_name = header.group(1)
            start = header.end()
            depth, pos = 1, start
            while pos < len(text) and depth > 0:
                if text[pos] == '(':
                    depth += 1
                elif text[pos] == ')':
                    depth -= 1
                pos += 1
            body = text[start:pos - 1]
            self.tables[table_name] = {'columns': [], 'types': {}}
            for part in self._split_columns(body):
                part = part.strip()
                if not part:
                    continue
                upper = part.upper().lstrip()
                if upper.startswith(('PRIMARY KEY', 'UNIQUE', 'CHECK', 'INDEX', 'CONSTRAINT')):
                    fk_match = re.search(
                        r'FOREIGN\s+KEY\s*\(\s*[`"\[]?(\w+)[`"\]]?\s*\)'
                        r'\s*REFERENCES\s+[`"\[]?(\w+)[`"\]]?\s*\(\s*[`"\[]?(\w+)[`"\]]?\s*\)',
                        part, re.IGNORECASE
                    )
                    if fk_match:
                        self.relationships.append({
                            'source': table_name,
                            'target': fk_match.group(2),
                            'fk_col': fk_match.group(1),
                            'pk_col': fk_match.group(3),
                            'type': 'foreign_key'
                        })
                    continue
                col_match = re.match(r'[`"\[]?(\w+)[`"\]]?\s+(\w+(?:\([^)]*\))?)', part, re.IGNORECASE)
                if col_match:
                    col_name = col_match.group(1)
                    col_type = col_match.group(2).upper()
                    self.tables[table_name]['columns'].append(col_name)
                    self.tables[table_name]['types'][col_name] = col_type
                    ref_match = re.search(
                        r'REFERENCES\s+[`"\[]?(\w+)[`"\]]?\s*\(\s*[`"\[]?(\w+)[`"\]]?\s*\)',
                        part, re.IGNORECASE
                    )
                    if ref_match:
                        self.relationships.append({
                            'source': table_name,
                            'target': ref_match.group(1),
                            'fk_col': col_name,
                            'pk_col': ref_match.group(2),
                            'type': 'foreign_key'
                        })

    @staticmethod
    def _split_columns(body):
        parts, depth, current = [], 0, []
        for ch in body:
            if ch == '(':
                depth += 1
                current.append(ch)
            elif ch == ')':
                depth -= 1
                current.append(ch)
            elif ch == ',' and depth == 0:
                parts.append(''.join(current))
                current = []
            else:
                current.append(ch)
        if current:
            parts.append(''.join(current))
        return parts

    def _parse_custom(self, schema_text):
        schema_text = re.sub(r'#.*', '', schema_text)
        schema_text = re.sub(r'//.*', '', schema_text)
        schema_text = re.sub(r'\s+', ' ', schema_text)
        table_blocks = re.findall(
            r'Table\s+(\w+)\s*\{(.*?)\}',
            schema_text,
            re.DOTALL | re.IGNORECASE
        )
        if not table_blocks:
            raise ValueError("No valid table definitions found")
        for table_name, columns_text in table_blocks:
            self.tables[table_name] = {'columns': [], 'types': {}}
            column_defs = [
                c.strip() for c in re.split(r'[;\n]', columns_text)
                if c.strip() and not c.strip().startswith(('//', '#'))
            ]
            for col_def in column_defs:
                if not col_def:
                    continue
                col_parts = col_def.split()
                if not col_parts:
                    continue
                col_name = col_parts[0]
                self.tables[table_name]['columns'].append(col_name)
                if len(col_parts) > 1:
                    self.tables[table_name]['types'][col_name] = col_parts[1].upper()
                remainder = ' '.join(col_parts[1:])
                fk_match = (
                    re.search(r'(?:fk|ref|references?)\s*[:\->]?\s*(\w+)(?:\((\w+)\))?', remainder, re.IGNORECASE)
                    or re.search(r'(\w+)\.(\w+)', remainder, re.IGNORECASE)
                )
                if fk_match:
                    ref_table = fk_match.group(1)
                    ref_col = fk_match.group(2) or 'id'
                    self.relationships.append({
                        'source': table_name,
                        'target': ref_table,
                        'fk_col': col_name,
                        'pk_col': ref_col,
                        'type': 'foreign_key'
                    })

    def _detect_column_relationships(self):
        column_map = defaultdict(list)
        for table, data in self.tables.items():
            for col in data['columns']:
                if col.lower() not in ['id']:
                    column_map[col.lower().strip()].append((table, col))
        for normalized_col, pairs in column_map.items():
            if len(pairs) > 1:
                for i in range(len(pairs)):
                    for j in range(i + 1, len(pairs)):
                        t1, c1 = pairs[i]
                        t2, c2 = pairs[j]
                        if not self._relationship_exists(t1, t2):
                            self.relationships.append({
                                'source': t1, 'target': t2,
                                'fk_col': c1, 'pk_col': c2,
                                'type': 'column_match'
                            })

    def _relationship_exists(self, t1, t2):
        return any(
            (r['source'] == t1 and r['target'] == t2) or
            (r['source'] == t2 and r['target'] == t1)
            for r in self.relationships
        )


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------
ALLOWED_EXTENSIONS = {'csv', 'xlsx', 'xls', 'json', 'parquet', 'pdf', 'docx'}


def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS


@app.route('/')
def index():
    return render_template('index.html')


@app.route('/analyze-folder', methods=['POST'])
def analyze_folder():
    try:
        if 'folder' not in request.files:
            return jsonify({'error': 'No file part'}), 400
        files = request.files.getlist('folder')
        if not files:
            return jsonify({'error': 'No selected file'}), 400

        upload_dir = app.config['UPLOAD_FOLDER']
        if os.path.exists(upload_dir):
            shutil.rmtree(upload_dir)
        os.makedirs(upload_dir, exist_ok=True)

        saved_count = 0
        for file in files:
            if file and allowed_file(file.filename):
                filename = secure_filename(file.filename)
                file.save(os.path.join(upload_dir, filename))
                saved_count += 1

        if saved_count == 0:
            return jsonify({'error': 'No supported files found'}), 400

        analyzer = DataAnalyzer()
        success, result = analyzer.analyze_folder(upload_dir)
        if not success:
            return jsonify({'error': result}), 500
        return jsonify(result)

    except Exception as e:
        return jsonify({'error': f'Server error: {str(e)}'}), 500


@app.route('/parse-schema', methods=['POST'])
def parse_schema():
    try:
        data = request.get_json()
        if not data or not data.get('schema'):
            return jsonify({'error': 'No schema provided'}), 400
        parser = SchemaParser()
        result = parser.parse(data['schema'])
        return jsonify(result)
    except Exception as e:
        return jsonify({'error': f'Server error: {str(e)}'}), 500


@app.route('/introspect-db', methods=['POST'])
def introspect_db():
    try:
        if 'db_file' not in request.files:
            return jsonify({'error': 'No file part'}), 400
        file = request.files['db_file']
        if not file or not file.filename:
            return jsonify({'error': 'No selected file'}), 400

        upload_dir = app.config['UPLOAD_FOLDER']
        if os.path.exists(upload_dir):
            shutil.rmtree(upload_dir)
        os.makedirs(upload_dir, exist_ok=True)

        filename = secure_filename(file.filename)
        db_path = os.path.join(upload_dir, filename)
        file.save(db_path)

        introspector = DatabaseIntrospector()
        result = introspector.introspect(db_path)
        return jsonify(result)

    except Exception as e:
        return jsonify({'error': f'Server error: {str(e)}'}), 500


if __name__ == '__main__':
    app.run(debug=True)
