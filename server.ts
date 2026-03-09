import express from "express";
import { createServer as createViteServer } from "vite";
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database(path.join(__dirname, 'products.db'));

// Initialize DB
db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    image TEXT,
    category TEXT,
    stock INTEGER DEFAULT 0,
    sales INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// Add sales column if it doesn't exist (for existing databases)
try {
  db.exec(`ALTER TABLE products ADD COLUMN sales INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  app.get("/api/products", (req, res) => {
    try {
      const { category, search, sort, minPrice, maxPrice, page = 1, limit = 10 } = req.query;
      let query = "SELECT * FROM products WHERE 1=1";
      const params = [];

      if (category && category !== 'all') {
        query += " AND category = ?";
        params.push(category);
      }

      if (search) {
        query += " AND name LIKE ?";
        params.push(`%${search}%`);
      }

      if (minPrice) {
        query += " AND price >= ?";
        params.push(Number(minPrice));
      }

      if (maxPrice) {
        query += " AND price <= ?";
        params.push(Number(maxPrice));
      }

      if (sort === 'price_asc') {
        query += " ORDER BY price ASC";
      } else if (sort === 'price_desc') {
        query += " ORDER BY price DESC";
      } else if (sort === 'newest') {
        query += " ORDER BY created_at DESC";
      } else if (sort === 'oldest') {
        query += " ORDER BY created_at ASC";
      } else if (sort === 'popular') {
        query += " ORDER BY sales DESC, created_at DESC";
      } else {
        query += " ORDER BY created_at DESC";
      }

      const offset = (Number(page) - 1) * Number(limit);
      query += ` LIMIT ? OFFSET ?`;
      params.push(Number(limit), offset);

      const products = db.prepare(query).all(...params);
      
      // Get total count for pagination
      let countQuery = "SELECT COUNT(*) as count FROM products WHERE 1=1";
      const countParams = [];
      if (category && category !== 'all') { countQuery += " AND category = ?"; countParams.push(category); }
      if (search) { countQuery += " AND name LIKE ?"; countParams.push(`%${search}%`); }
      if (minPrice) { countQuery += " AND price >= ?"; countParams.push(Number(minPrice)); }
      if (maxPrice) { countQuery += " AND price <= ?"; countParams.push(Number(maxPrice)); }
      
      const total = db.prepare(countQuery).get(...countParams).count;

      res.json({ products, total, page: Number(page), totalPages: Math.ceil(total / Number(limit)) });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/products/:id", (req, res) => {
    try {
      const product = db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id);
      if (product) {
        res.json(product);
      } else {
        res.status(404).json({ error: "Product not found" });
      }
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/products", (req, res) => {
    try {
      const { name, description, price, image, category, stock } = req.body;
      const id = 'p_' + Date.now() + Math.random().toString(36).substr(2, 9);
      
      const stmt = db.prepare(`
        INSERT INTO products (id, name, description, price, image, category, stock)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      
      stmt.run(id, name, description, price, image, category, stock || 0);
      
      const newProduct = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
      res.status(201).json(newProduct);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/products/:id", (req, res) => {
    try {
      const { name, description, price, image, category, stock } = req.body;
      const id = req.params.id;
      
      const stmt = db.prepare(`
        UPDATE products 
        SET name = ?, description = ?, price = ?, image = ?, category = ?, stock = ?
        WHERE id = ?
      `);
      
      const result = stmt.run(name, description, price, image, category, stock, id);
      
      if (result.changes > 0) {
        const updatedProduct = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
        res.json(updatedProduct);
      } else {
        res.status(404).json({ error: "Product not found" });
      }
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/products/:id", (req, res) => {
    try {
      const result = db.prepare("DELETE FROM products WHERE id = ?").run(req.params.id);
      if (result.changes > 0) {
        res.json({ message: "Product deleted successfully" });
      } else {
        res.status(404).json({ error: "Product not found" });
      }
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(\`Server running on http://localhost:\${PORT}\`);
  });
}

startServer();
