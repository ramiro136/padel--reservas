// ============================================
// Servidor - Sistema de Reservas de Pádel (Producción)
// ============================================
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Inicializar la IA de Google
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Configuración de la base de datos para TiDB Cloud (SSL OBLIGATORIO)
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT || 4000,
  ssl: {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true
  }
});

// MIDDLEWARES
function verificarToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Acceso denegado.' });
  try {
    const verificado = jwt.verify(token, process.env.JWT_SECRET);
    req.usuario = verificado;
    next();
  } catch (error) { res.status(403).json({ error: 'Token inválido.' }); }
}

function soloAdminODueno(req, res, next) {
  if (req.usuario.rol !== 'admin' && req.usuario.rol !== 'dueno') {
    return res.status(403).json({ error: 'Acceso exclusivo para administradores o dueños' });
  }
  next();
}

// RUTA CHATBOT
app.post('/api/chat', async (req, res) => {
    const { mensaje } = req.body;
    if (!mensaje) return res.status(400).json({ error: 'Falta el mensaje' });
    try {
        const model = genAI.getGenerativeModel({ model: "gemini-3.5-flash-lite" });
        const prompt = `Sos el asistente virtual del club de pádel. Tus reglas son: - Hay canchas en Paraná, Santa Fe y Resistencia. - El pago puede ser total o una seña del 50%. - Los saldos pendientes se pagan antes de usar la cancha. - Las cancelaciones no tienen devolución de dinero. Respondé de forma amable, breve y en español. El usuario dice: ${mensaje}`;
        const result = await model.generateContent(prompt);
        res.json({ respuesta: result.response.text() });
    } catch (error) { res.status(500).json({ error: 'Error de IA.' }); }
});

// RUTAS PÚBLICAS
app.get('/api/ciudades', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM ciudades');
    res.json(rows);
  } catch (error) {
    console.error(error); res.status(500).json({ error: 'Error al conectar a la BD' });
  }
});

app.get('/api/buscar-canchas', async (req, res) => {
  try {
    const { ciudad_id, fecha } = req.query;
    const [canchas] = await pool.query('SELECT id, nombre, precio_hora FROM canchas WHERE ciudad_id = ? AND activa = 1', [ciudad_id]);
    const [horarios] = await pool.query("SELECT TIME_FORMAT(hora, '%H:%i') AS hora FROM horarios ORDER BY hora");
    const [turnosOcupados] = await pool.query("SELECT cancha_id, TIME_FORMAT(hora_inicio, '%H:%i') AS hora FROM turnos WHERE fecha = ? AND estado = 'ocupado'", [fecha]);
    res.json({ fecha, canchas, horarios: horarios.map(h => h.hora), turnosOcupados });
  } catch (error) {
    console.error(error); res.status(500).json({ error: 'Error al buscar' });
  }
});

app.post('/api/registro', async (req, res) => {
  const { nombre, email, password } = req.body;
  try {
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);
    await pool.query('INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, "cliente")', [nombre, email, hash]);
    res.status(201).json({ mensaje: 'Registrado' });
  } catch (e) { 
    console.error(e);
    res.status(409).json({ error: 'Email ya registrado' }); 
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const [users] = await pool.query('SELECT * FROM usuarios WHERE email = ?', [email]);
    if (users.length === 0) return res.status(401).json({ error: 'Credenciales incorrectas' });
    const valida = await bcrypt.compare(password, users[0].password_hash);
    if (!valida) return res.status(401).json({ error: 'Credenciales incorrectas' });
    
    const token = jwt.sign({ 
        id: users[0].id, nombre: users[0].nombre, email: users[0].email, 
        rol: users[0].rol, ciudad_id: users[0].ciudad_id
    }, process.env.JWT_SECRET, { expiresIn: '2h' });
    
    res.json({ token, usuario: { id: users[0].id, nombre: users[0].nombre, rol: users[0].rol, ciudad_id: users[0].ciudad_id } });
  } catch (error) {
    console.error(error); res.status(500).json({ error: 'Error en el servidor' });
  }
});

app.post('/api/reservar', verificarToken, async (req, res) => {
  const { cancha_id, fecha, hora, tipo_pago, tarjeta, vencimiento, pin } = req.body; 
  const usuario_id = req.usuario.id;
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const fechaReserva = new Date(fecha + 'T00:00:00'); 
  if (fechaReserva < hoy) return res.status(400).json({ error: 'Fecha pasada.' });
  if (!tarjeta || !vencimiento || !pin) return res.status(400).json({ error: 'Faltan datos de tarjeta.' });

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    let [turnos] = await connection.query('SELECT id, estado FROM turnos WHERE cancha_id = ? AND fecha = ? AND hora_inicio = ?', [cancha_id, fecha, hora]);
    let turnoId;
    if (turnos.length > 0) {
      if (turnos[0].estado === 'ocupado') throw new Error('Turno ya reservado');
      turnoId = turnos[0].id;
      await connection.query("UPDATE turnos SET estado = 'ocupado' WHERE id = ?", [turnoId]);
    } else {
      const [result] = await connection.query("INSERT INTO turnos (cancha_id, fecha, hora_inicio, hora_fin, estado) VALUES (?, ?, ?, ADDTIME(?, '01:30:00'), 'ocupado')", [cancha_id, fecha, hora, hora]);
      turnoId = result.insertId;
    }
    const [cancha] = await connection.query('SELECT nombre, precio_hora FROM canchas WHERE id = ?', [cancha_id]);
    const monto_total = cancha[0].precio_hora;
    let monto_pagado = tipo_pago === 'total' ? monto_total : monto_total / 2;
    let saldo_pendiente = monto_total - monto_pagado;
    const [reservaResult] = await connection.query(
      "INSERT INTO reservas (usuario_id, turno_id, monto_total, monto_pagado, saldo_pendiente, estado) VALUES (?, ?, ?, ?, ?, 'confirmada')",
      [usuario_id, turnoId, monto_total, monto_pagado, saldo_pendiente]
    );
    await connection.query("INSERT INTO pagos (reserva_id, monto, tipo) VALUES (?, ?, ?)", [reservaResult.insertId, monto_pagado, tipo_pago]);
    await connection.commit();
    
    fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'accept': 'application/json', 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ sender: { name: "Padel Reservas", email: process.env.MAIL_USER }, to: [{ email: req.usuario.email, name: req.usuario.nombre }], subject: "Confirmación de Reserva", htmlContent: `<h2>¡Reserva Confirmada!</h2><p>Hola <strong>${req.usuario.nombre}</strong>, tu reserva fue un éxito.</p><p>Detalle: <strong>${cancha[0].nombre}</strong> el día <strong>${fecha}</strong> a las <strong>${hora}</strong>.</p><p>Total: $${monto_total} | Abonado: $${monto_pagado} | Saldo: $${saldo_pendiente}</p>` })
    }).catch(err => console.error('Error correo:', err));
    
    res.status(201).json({ mensaje: 'Reserva confirmada', reserva_id: reservaResult.insertId });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(409).json({ error: error.message }); 
  } finally { if (connection) connection.release(); }
});

app.get('/api/mis-reservas', verificarToken, async (req, res) => {
  try {
    const [reservas] = await pool.query(`SELECT r.id, r.monto_total, r.monto_pagado, r.saldo_pendiente, r.estado, c.nombre AS cancha, t.fecha, TIME_FORMAT(t.hora_inicio, '%H:%i') AS hora FROM reservas r JOIN turnos t ON r.turno_id = t.id JOIN canchas c ON t.cancha_id = c.id WHERE r.usuario_id = ? AND r.estado = 'confirmada' ORDER BY t.fecha DESC`, [req.usuario.id]);
    res.json(reservas);
  } catch (error) { res.status(500).json({ error: 'Error' }); }
});

app.post('/api/mis-reservas/:id/pagar', verificarToken, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [res] = await connection.query('SELECT saldo_pendiente FROM reservas WHERE id = ? AND usuario_id = ? AND estado = "confirmada"', [req.params.id, req.usuario.id]);
    if (res.length === 0 || res[0].saldo_pendiente <= 0) throw new Error('No válido');
    await connection.query('UPDATE reservas SET monto_pagado = monto_total, saldo_pendiente = 0 WHERE id = ?', [req.params.id]);
    await connection.query('INSERT INTO pagos (reserva_id, monto, tipo) VALUES (?, ?, "total")', [req.params.id, res[0].saldo_pendiente]);
    await connection.commit(); res.json({ mensaje: 'Pagado' });
  } catch (error) { await connection.rollback(); res.status(400).json({ error: error.message }); } finally { connection.release(); }
});

app.delete('/api/mis-reservas/:id', verificarToken, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [res] = await connection.query('SELECT turno_id, monto_pagado FROM reservas WHERE id = ? AND usuario_id = ? AND estado = "confirmada"', [req.params.id, req.usuario.id]);
    if (res.length === 0) throw new Error('No encontrada');
    await connection.query('UPDATE reservas SET estado = "cancelada" WHERE id = ?', [req.params.id]);
    await connection.query('UPDATE turnos SET estado = "libre" WHERE id = ?', [res[0].turno_id]);
    await connection.commit(); res.json({ mensaje: 'Cancelada. Retenido: $' + res[0].monto_pagado });
  } catch (error) { await connection.rollback(); res.status(400).json({ error: error.message }); } finally { connection.release(); }
});

// RUTAS ADMIN Y DUEÑO
app.get('/api/admin/dashboard', verificarToken, soloAdminODueno, async (req, res) => {
  try {
    const hoy = new Date().toISOString().split('T')[0];
    const esDueno = req.usuario.rol === 'dueno';
    const ciudadId = req.usuario.ciudad_id;
    const filterJoin = esDueno ? " JOIN turnos t ON r.turno_id = t.id JOIN canchas c ON t.cancha_id = c.id WHERE c.ciudad_id = ? AND " : " WHERE ";
    const params = esDueno ? [ciudadId] : [];

    const [ingresos] = await pool.query(`SELECT SUM(p.monto) as total FROM pagos p JOIN reservas r ON p.reserva_id = r.id ${filterJoin} r.estado = 'confirmada' AND DATE(p.fecha) = ?`, [...params, hoy]);
    const [activas] = await pool.query(`SELECT COUNT(*) as total FROM reservas r ${filterJoin} r.estado = 'confirmada'`, params);
    const [saldos] = await pool.query(`SELECT SUM(r.saldo_pendiente) as total FROM reservas r ${filterJoin} r.estado = 'confirmada'`, params);
    const [retenidos] = await pool.query(`SELECT SUM(p.monto) as total FROM pagos p JOIN reservas r ON p.reserva_id = r.id ${filterJoin} r.estado = 'cancelada'`, params);

    res.json({ ingresosHoy: ingresos[0].total || 0, reservasActivas: activas[0].total || 0, saldosPendientes: saldos[0].total || 0, montosRetenidos: retenidos[0].total || 0 });
  } catch (error) { res.status(500).json({ error: 'Error dashboard' }); }
});

app.get('/api/admin/reservas', verificarToken, soloAdminODueno, async (req, res) => {
  try {
    let query = `SELECT r.id, c.nombre AS cancha, t.fecha, TIME_FORMAT(t.hora_inicio, '%H:%i') AS hora, u.nombre AS cliente, r.saldo_pendiente FROM reservas r JOIN turnos t ON r.turno_id = t.id JOIN canchas c ON t.cancha_id = c.id JOIN usuarios u ON r.usuario_id = u.id WHERE r.estado = 'confirmada'`;
    let params = [];
    if (req.usuario.rol === 'dueno') {
      query += ` AND c.ciudad_id = ?`;
      params.push(req.usuario.ciudad_id);
    }
    query += ` ORDER BY t.fecha ASC`;
    const [reservas] = await pool.query(query, params);
    res.json(reservas);
  } catch (error) { res.status(500).json({ error: 'Error' }); }
});

app.delete('/api/admin/reservas/:id', verificarToken, soloAdminODueno, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [res] = await connection.query('SELECT r.turno_id, c.ciudad_id FROM reservas r JOIN turnos t ON r.turno_id = t.id JOIN canchas c ON t.cancha_id = c.id WHERE r.id = ? AND r.estado = "confirmada"', [req.params.id]);
    if (res.length === 0) throw new Error('No encontrada');
    if (req.usuario.rol === 'dueno' && res[0].ciudad_id !== req.usuario.ciudad_id) throw new Error('No podés cancelar reservas de otra ciudad.');
    await connection.query('UPDATE reservas SET estado = "cancelada" WHERE id = ?', [req.params.id]);
    await connection.query('UPDATE turnos SET estado = "libre" WHERE id = ?', [res[0].turno_id]);
    await connection.commit(); res.json({ mensaje: 'Cancelada' });
  } catch (error) { await connection.rollback(); res.status(400).json({ error: error.message }); } finally { connection.release(); }
});

app.get('/api/admin/horarios', verificarToken, soloAdminODueno, async (req, res) => {
  const [horarios] = await pool.query("SELECT id, TIME_FORMAT(hora, '%H:%i') AS hora FROM horarios ORDER BY hora");
  res.json(horarios);
});

app.post('/api/admin/horarios', verificarToken, async (req, res) => {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo el Admin global puede crear horarios' });
  const { hora } = req.body;
  try {
    const [result] = await pool.query('INSERT INTO horarios (hora) VALUES (?)', [hora]);
    res.status(201).json({ id: result.insertId, hora });
  } catch (error) { res.status(409).json({ error: 'Ya existe' }); }
});

app.delete('/api/admin/horarios/:id', verificarToken, async (req, res) => {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo el Admin global puede borrar horarios' });
  try {
    await pool.query('DELETE FROM horarios WHERE id = ?', [req.params.id]);
    res.json({ mensaje: 'Eliminado' });
  } catch (error) { res.status(500).json({ error: 'Error' }); }
});

// ESCUCHAR EN 0.0.0.0 PARA RENDER
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => { console.log(`Servidor corriendo en el puerto ${PORT}`); });