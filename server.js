/*
  Tienda de tarjetas virtuales
  - Login con credenciales (usuario y password) usando sesiones
  - Catálogo de tarjetas virtuales
  - Carrito de compra
  - Checkout con Mercado Pago (real) y Yape (simulado QR)
  - Envío de la tarjeta virtual por correo electrónico después del pago
*/

const express = require('express');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const cors = require('cors');
const dotenv = require('dotenv');
const nodemailer = require('nodemailer');
const { v4: uuidv4 } = require('uuid');

// Mercado Pago SDK (requiere MP_ACCESS_TOKEN)
const mercadopago = require('mercadopago');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Config sesión (memoria - para producción usar store persistente)
app.use(session({
  secret: process.env.SESSION_SECRET || 'devsecret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 } // 1 hora
}));

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static frontend
app.use(express.static(path.join(__dirname, 'public')));

// Configurar Mercado Pago si hay token
if (process.env.MP_ACCESS_TOKEN) {
  mercadopago.configure({ access_token: process.env.MP_ACCESS_TOKEN });
}

// Cargar catálogo
const PRODUCTS_PATH = path.join(__dirname, 'data', 'products.json');
function loadProducts() {
  try {
    const raw = fs.readFileSync(PRODUCTS_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
}

// Middleware de auth
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  return res.status(401).json({ error: 'No autenticado' });
}

// Rutas de auth
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const adminUser = process.env.ADMIN_USER || 'admin@example.com';
  const adminPass = process.env.ADMIN_PASS || 'changeme';

  if (username === adminUser && password === adminPass) {
    req.session.user = { username };
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'Credenciales inválidas' });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', (req, res) => {
  if (req.session && req.session.user) return res.json({ user: req.session.user });
  return res.json({ user: null });
});

// Rutas catálogo
app.get('/api/products', requireAuth, (req, res) => {
  return res.json(loadProducts());
});

// Carrito en sesión
app.get('/api/cart', requireAuth, (req, res) => {
  req.session.cart = req.session.cart || [];
  res.json(req.session.cart);
});

app.post('/api/cart/add', requireAuth, (req, res) => {
  const { productId, quantity } = req.body;
  const catalog = loadProducts();
  const product = catalog.find(p => p.id === productId);
  if (!product) return res.status(404).json({ error: 'Producto no encontrado' });

  req.session.cart = req.session.cart || [];
  const existing = req.session.cart.find(i => i.product.id === productId);
  if (existing) existing.quantity += Number(quantity || 1);
  else req.session.cart.push({ id: uuidv4(), product, quantity: Number(quantity || 1) });

  res.json({ ok: true, cart: req.session.cart });
});

app.post('/api/cart/remove', requireAuth, (req, res) => {
  const { itemId } = req.body;
  req.session.cart = (req.session.cart || []).filter(i => i.id !== itemId);
  res.json({ ok: true, cart: req.session.cart });
});

app.post('/api/cart/clear', requireAuth, (req, res) => {
  req.session.cart = [];
  res.json({ ok: true });
});

function calculateCartTotals(cart) {
  const subtotal = cart.reduce((acc, i) => acc + i.product.price * i.quantity, 0);
  return { subtotal, total: subtotal };
}

// Checkout
app.post('/api/checkout', requireAuth, async (req, res) => {
  const { method, email } = req.body; // method: 'mercadopago' | 'yape'
  const cart = req.session.cart || [];
  if (!cart.length) return res.status(400).json({ error: 'Carrito vacío' });
  if (!email) return res.status(400).json({ error: 'Email requerido' });
  const { total } = calculateCartTotals(cart);

  if (method === 'mercadopago') {
    if (!process.env.MP_ACCESS_TOKEN) {
      return res.status(400).json({ error: 'Mercado Pago no configurado' });
    }
    try {
      const preference = {
        items: cart.map(i => ({
          title: i.product.name,
          quantity: i.quantity,
          currency_id: 'PEN',
          unit_price: Number(i.product.price)
        })),
        back_urls: {
          success: `${process.env.BASE_URL || 'http://localhost:3000'}/success.html`,
          failure: `${process.env.BASE_URL || 'http://localhost:3000'}/failure.html`,
          pending: `${process.env.BASE_URL || 'http://localhost:3000'}/pending.html`
        },
        auto_return: 'approved',
        notification_url: `${process.env.BASE_URL || 'http://localhost:3000'}/api/webhook/mercadopago`,
        metadata: { email }
      };

      const result = await mercadopago.preferences.create(preference);
      req.session.pendingCheckout = { method, email, total, preferenceId: result.body.id };
      return res.json({ init_point: result.body.init_point, sandbox_init_point: result.body.sandbox_init_point });
    } catch (e) {
      console.error('MP error', e);
      return res.status(500).json({ error: 'Error creando preferencia' });
    }
  } else if (method === 'yape') {
    // Simular un pago Yape mostrando un QR
    const paymentId = uuidv4();
    req.session.pendingCheckout = { method, email, total, paymentId };
    return res.json({ qr: `/yape-qr/${paymentId}.png`, paymentId });
  }

  return res.status(400).json({ error: 'Método de pago inválido' });
});

// Webhook de Mercado Pago (simples, para demo)
app.post('/api/webhook/mercadopago', express.json(), async (req, res) => {
  // En un sistema real, verificar firma, consultar payment/merchant_order, etc.
  // Aquí solo recibimos y respondemos 200.
  res.status(200).send('OK');
});

// Confirmación manual de Yape simulado (en real, sería un webhook/botón admin)
app.post('/api/yape/confirm', requireAuth, (req, res) => {
  const { paymentId } = req.body;
  if (!req.session.pendingCheckout || req.session.pendingCheckout.paymentId !== paymentId) {
    return res.status(400).json({ error: 'Pago no encontrado' });
  }
  finalizeOrderAndSend(req, res).catch(err => {
    console.error(err);
    res.status(500).json({ error: 'Error finalizando pedido' });
  });
});

// Finalizar pedido y enviar tarjetas por email
async function finalizeOrderAndSend(req, res) {
  const cart = req.session.cart || [];
  const { email } = req.session.pendingCheckout || {};
  if (!email) return res.status(400).json({ error: 'Sin email' });

  // Generar códigos de tarjetas virtuales (simulados)
  const codes = cart.flatMap(item => Array.from({ length: item.quantity }).map(() => ({
    product: item.product.name,
    code: uuidv4().replace(/-/g, '').slice(0, 16).toUpperCase()
  })));

  await sendEmailWithCodes(email, codes);

  // limpiar carrito y pending
  req.session.cart = [];
  req.session.pendingCheckout = null;

  res.json({ ok: true, delivered: codes.length });
}

// Enviar email
async function sendEmailWithCodes(toEmail, codes) {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  const html = `
    <h2>Gracias por tu compra</h2>
    <p>Estas son tus tarjetas:</p>
    <ul>
      ${codes.map(c => `<li><strong>${c.product}:</strong> <code>${c.code}</code></li>`).join('')}
    </ul>
  `;

  await transporter.sendMail({
    from: process.env.FROM_EMAIL || 'no-reply@virtualcards.local',
    to: toEmail,
    subject: 'Tus tarjetas virtuales',
    html
  });
}

// Endpoint para completar MP después de redirección (demo: finalizar al éxito)
app.get('/api/complete/mp', requireAuth, async (req, res) => {
  // En producción, validar payment_id/status con API de MP
  try {
    await finalizeOrderAndSend(req, res);
  } catch (e) {
    res.status(500).json({ error: 'Error completando pedido' });
  }
});

// Rutas frontend fallback
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`);
});
