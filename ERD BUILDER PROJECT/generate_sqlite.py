import sqlite3
import os

os.makedirs('test_data', exist_ok=True)
db_path = 'test_data/library.db'

# Remove existing
if os.path.exists(db_path):
    os.remove(db_path)

conn = sqlite3.connect(db_path)
cursor = conn.cursor()

# 1. Authors
cursor.execute('''
    CREATE TABLE authors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        birth_year INTEGER
    )
''')

# 2. Books
cursor.execute('''
    CREATE TABLE books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        author_id INTEGER,
        isbn TEXT,
        published_year INTEGER,
        FOREIGN KEY (author_id) REFERENCES authors (id)
    )
''')

# 3. Members
cursor.execute('''
    CREATE TABLE members (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        join_date DATE
    )
''')

# 4. Loans (Junction)
cursor.execute('''
    CREATE TABLE loans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id INTEGER,
        member_id INTEGER,
        loan_date DATE,
        return_date DATE,
        FOREIGN KEY (book_id) REFERENCES books (id),
        FOREIGN KEY (member_id) REFERENCES members (id)
    )
''')

# Insert Data
cursor.executemany('INSERT INTO authors (name, birth_year) VALUES (?, ?)', [
    ('J.K. Rowling', 1965),
    ('George Orwell', 1903),
    ('J.R.R. Tolkien', 1892)
])

cursor.executemany('INSERT INTO books (title, author_id, published_year) VALUES (?, ?, ?)', [
    ('Harry Potter', 1, 1997),
    ('1984', 2, 1949),
    ('The Hobbit', 3, 1937)
])

conn.commit()
conn.close()
print(f"Created {db_path} with 4 tables.")
