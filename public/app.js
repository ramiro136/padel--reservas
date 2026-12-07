const API_URL = '/api';

const token = localStorage.getItem('token');
const usuarioGuardado = localStorage.getItem('usuario');
const userInfoDiv = document.getElementById('user-info');

if (token && usuarioGuardado) {
    const user = JSON.parse(usuarioGuardado);
    
    if (user.rol === 'admin') {
        userInfoDiv.innerHTML = `
            <span class="me-3">Hola, <strong>${user.nombre}</strong></span>
            <a href="/admin.html" class="btn btn-warning btn-sm me-2">Ir al Panel Admin</a>
            <button class="btn btn-outline-danger btn-sm" onclick="cerrarSesion()">Salir</button>
        `;
        document.getElementById('app-container').style.display = 'none';
        document.getElementById('login-prompt').innerHTML = `
            <div class="login-box">
                <h3 class="text-warning">Modo Administrador</h3>
                <p class="text-light">Para gestionar las reservas y ver la recaudación, hacé clic en el botón amarillo "Ir al Panel Admin".</p>
            </div>
        `;
        document.getElementById('login-prompt').style.display = 'block';
    } else {
        userInfoDiv.innerHTML = `
            <span class="me-3">Hola, <strong>${user.nombre}</strong></span>
            <a href="/mis-reservas.html" class="btn btn-outline-light btn-sm me-2">Mis Reservas</a>
            <button class="btn btn-outline-danger btn-sm" onclick="cerrarSesion()">Salir</button>
        `;
        document.getElementById('app-container').style.display = 'block';
        document.getElementById('login-prompt').style.display = 'none';
    }
} else {
    userInfoDiv.innerHTML = ''; 
    document.getElementById('app-container').style.display = 'none';
    document.getElementById('login-prompt').style.display = 'block';
}

function cerrarSesion() {
    localStorage.removeItem('token');
    localStorage.removeItem('usuario');
    window.location.href = '/login.html';
}

const inputFecha = document.getElementById('input-fecha');
if (inputFecha) {
    const hoy = new Date();
    const offset = hoy.getTimezoneOffset() * 60000;
    const fechaMinima = new Date(hoy.getTime() - offset).toISOString().split('T')[0];
    inputFecha.min = fechaMinima;
}

document.addEventListener('DOMContentLoaded', async () => {
    if (!document.getElementById('select-ciudad')) return; 
    try {
        const res = await fetch(`${API_URL}/ciudades`);
        const ciudades = await res.json();
        const select = document.getElementById('select-ciudad');
        ciudades.forEach(ciudad => {
            const option = document.createElement('option');
            option.value = ciudad.id;
            option.textContent = ciudad.nombre;
            select.appendChild(option);
        });
    } catch (error) { console.error('Error cargando ciudades:', error); }
});

document.getElementById('btn-buscar')?.addEventListener('click', async () => {
    const ciudadId = document.getElementById('select-ciudad').value;
    const fecha = document.getElementById('input-fecha').value;
    if (!ciudadId || !fecha) { alert('Seleccioná ciudad y fecha.'); return; }

    try {
        const res = await fetch(`${API_URL}/buscar-canchas?ciudad_id=${ciudadId}&fecha=${fecha}`);
        const data = await res.json();
        window.datosBusqueda = data;
        renderizarCanchas(data.canchas);
        document.getElementById('resultados').classList.remove('d-none');
        document.getElementById('horarios-container').classList.add('d-none'); 
    } catch (error) { alert('Error al buscar canchas'); }
});

function renderizarCanchas(canchas) {
    const contenedor = document.getElementById('lista-canchas');
    contenedor.innerHTML = '';
    if (canchas.length === 0) {
        contenedor.innerHTML = '<div class="col-12"><p class="text-warning">No hay canchas disponibles en esta ciudad.</p></div>';
        return;
    }
    canchas.forEach(cancha => {
        const div = document.createElement('div');
        div.className = 'col-12 col-md-6';
        div.innerHTML = `
            <div class="card-cancha p-4 h-100" onclick="mostrarHorarios(${cancha.id}, '${cancha.nombre}')">
                <div class="d-flex justify-content-between align-items-center mb-2">
                    <h5 class="mb-0 fw-bold">${cancha.nombre}</h5>
                    <span class="badge bg-success">Disponible</span>
                </div>
                <p class="text-secondary mb-0 small">Valor: <strong class="text-light">$${cancha.precio_hora}</strong></p>
            </div>`;
        contenedor.appendChild(div);
    });
}

function mostrarHorarios(canchaId, nombreCancha) {
    const data = window.datosBusqueda;
    document.getElementById('nombre-cancha-seleccionada').textContent = nombreCancha;
    const grilla = document.getElementById('grilla-horarios');
    grilla.innerHTML = '';

    data.horarios.forEach(hora => {
        const ocupado = data.turnosOcupados.find(t => t.cancha_id === canchaId && t.hora === hora);
        const btn = document.createElement('button');
        btn.className = `btn-turno ${ocupado ? 'ocupado' : ''}`;
        btn.textContent = hora;
        
        if (!ocupado) {
            btn.onclick = () => abrirModalPago(canchaId, nombreCancha, hora);
        }
        grilla.appendChild(btn);
    });
    document.getElementById('horarios-container').classList.remove('d-none');
}

function abrirModalPago(canchaId, nombreCancha, hora) {
    const modalHTML = `
        <div class="modal fade show" id="modalPago" style="display: block; background: rgba(0,0,0,0.8);" tabindex="-1">
            <div class="modal-dialog">
                <div class="modal-content" style="background: #1e293b; color: white; border: 1px solid #10b981;">
                    <div class="modal-header border-0">
                        <h5 class="modal-title">💳 Pago Simulado</h5>
                        <button type="button" class="btn-close btn-close-white" onclick="cerrarModal()"></button>
                    </div>
                    <div class="modal-body">
                        <p>Reservando <strong>${nombreCancha}</strong> a las <strong>${hora}</strong>.</p>
                        <div class="mb-3">
                            <label>Número de Tarjeta</label>
                            <input type="text" id="card-num" class="form-control" placeholder="1234 5678 9012 3456" maxlength="16">
                        </div>
                        <div class="row mb-3">
                            <div class="col-6">
                                <label>Vencimiento (MM/AA)</label>
                                <input type="text" id="card-venc" class="form-control" placeholder="MM/AA" maxlength="5">
                            </div>
                            <div class="col-6">
                                <label>PIN Seguridad</label>
                                <input type="password" id="card-pin" class="form-control" placeholder="123" maxlength="3">
                            </div>
                        </div>
                        <div class="mb-3">
                            <label>Forma de Pago</label>
                            <select id="card-tipo" class="form-select">
                                <option value="total">Pagar Totalidad (100%)</option>
                                <option value="sena">Pagar Seña (50%)</option>
                            </select>
                        </div>
                        <button class="btn btn-success w-100" onclick="procesarPago(${canchaId}, '${hora}')">Confirmar Pago</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);

    const vencInput = document.getElementById('card-venc');
    vencInput.addEventListener('input', function(e) {
        let value = e.target.value.replace(/\D/g, ''); 
        if (value.length > 2) {
            value = value.substring(0, 2) + '/' + value.substring(2, 4);
        }
        e.target.value = value;
    });
}

function cerrarModal() {
    const modal = document.getElementById('modalPago');
    if (modal) modal.remove();
}

async function procesarPago(canchaId, hora) {
    const tarjeta = document.getElementById('card-num').value;
    const vencimiento = document.getElementById('card-venc').value;
    const pin = document.getElementById('card-pin').value;
    const tipo_pago = document.getElementById('card-tipo').value;

    if (tarjeta.length < 15 || vencimiento.length < 5 || pin.length < 3) {
        alert('Por favor, completá bien los datos de la tarjeta (Vencimiento MM/AA).');
        return;
    }

    const fecha = window.datosBusqueda.fecha;
    
    try {
        const res = await fetch(`${API_URL}/reservar`, {
            method: 'POST',
            headers: { 
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${localStorage.getItem('token')}`
            },
            body: JSON.stringify({ 
                cancha_id: canchaId, fecha: fecha, hora: hora, tipo_pago: tipo_pago, tarjeta, vencimiento, pin
            })
        });
        const resultado = await res.json();

        if (res.ok) {
            alert('¡Pago procesado y reserva confirmada! Revisá tu correo electrónico.');
            cerrarModal();
            document.getElementById('btn-buscar').click(); 
        } else {
            alert('FALLÓ: ' + resultado.error);
        }
    } catch (error) {
        alert('Error grave: El servidor se apagó.');
    }
}