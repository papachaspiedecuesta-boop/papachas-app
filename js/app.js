import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, addDoc, updateDoc,
  deleteDoc, query, where, orderBy, onSnapshot, serverTimestamp, setDoc }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
let perfil = null;     // { nombre, rol, cargo }
let desuscribir = [];  // listeners activos

// ---------- LOGIN: nombre + PIN ----------
// El PIN se convierte en contraseña (mínimo 6 caracteres) con un sufijo fijo.
const correoDe = (nombre) => `${nombre.trim().toLowerCase().replace(/\s+/g, ".")}@papachas.app`;
const claveDe = (pin) => `pp-${pin}`;

$("btn-entrar").onclick = async () => {
  $("error").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, correoDe($("nombre").value), claveDe($("pin").value));
  } catch {
    $("error").textContent = "Nombre o PIN incorrecto";
  }
};
$("btn-salir").onclick = () => signOut(auth);

onAuthStateChanged(auth, async (user) => {
  desuscribir.forEach((f) => f()); desuscribir = [];
  if (!user) { mostrar("login"); return; }
  const snap = await getDoc(doc(db, "usuarios", user.uid));
  if (!snap.exists()) { $("error").textContent = "Usuario sin perfil"; signOut(auth); return; }
  perfil = { uid: user.uid, ...snap.data() };
  $("usuario-info").textContent = `${perfil.nombre} (${perfil.rol})`;
  construirMenu();
  mostrar("app");
  abrirModulo("asistencia");
});

function mostrar(pantalla) {
  $("login").classList.toggle("oculto", pantalla !== "login");
  $("app").classList.toggle("oculto", pantalla !== "app");
}

// ---------- PERMISOS POR ROL ----------
const MODULOS = {
  asistencia:  { titulo: "Asistencia",     roles: ["admin", "encargado", "empleado"] },
  checklist:   { titulo: "Checklist",      roles: ["admin", "encargado", "empleado"] },
  inventario:  { titulo: "Inventario",     roles: ["admin", "encargado"] },
  cajero:      { titulo: "Cierre de caja", roles: ["admin", "encargado", "cajero"] },
  facturas:    { titulo: "Facturas",       roles: ["admin", "encargado", "cajero"] },
  nomina:      { titulo: "Nómina",         roles: ["admin"] },
  contable:    { titulo: "Contable",       roles: ["admin"] },
  ajustes:     { titulo: "Ajustes",        roles: ["admin"] }
};

function construirMenu() {
  const menu = $("menu");
  menu.innerHTML = "";
  Object.entries(MODULOS)
    .filter(([, m]) => m.roles.includes(perfil.rol))
    .forEach(([clave, m]) => {
      const b = document.createElement("button");
      b.textContent = m.titulo;
      b.onclick = () => abrirModulo(clave);
      menu.appendChild(b);
    });
}

// ---------- ENRUTADOR ----------
function abrirModulo(clave) {
  desuscribir.forEach((f) => f()); desuscribir = [];
  const vistas = { asistencia, checklist, inventario, cajero, facturas, nomina, contable, ajustes };
  vistas[clave]?.();
}

const limpiar = (html) => ($("contenido").innerHTML = html);
const escapar = (t) => String(t ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- ASISTENCIA (tiempo real) ----------
function asistencia() {
  limpiar(`<h2>Asistencia</h2>
    <button id="marcar">Marcar entrada / salida</button>
    <h3>Hoy</h3><ul id="lista"></ul>`);
  $("marcar").onclick = async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const q = query(collection(db, "asistencia"), where("uid", "==", perfil.uid), where("fecha", "==", hoy));
    const docs = await getDocs(q);
    const abierta = docs.docs.find((d) => !d.data().salida);
    if (abierta) await updateDoc(abierta.ref, { salida: serverTimestamp() });
    else await addDoc(collection(db, "asistencia"),
      { uid: perfil.uid, nombre: perfil.nombre, fecha: hoy, entrada: serverTimestamp(), salida: null });
  };
  const q = query(collection(db, "asistencia"),
    where("fecha", "==", new Date().toISOString().slice(0, 10)));
  desuscribir.push(onSnapshot(q, (s) => {
    $("lista").innerHTML = s.docs.map((d) => {
      const a = d.data();
      return `<li>${escapar(a.nombre)} — ${a.salida ? "salió" : "en turno"}</li>`;
    }).join("");
  }));
}

// ---------- CHECKLIST (por cargo) ----------
function checklist() {
  limpiar(`<h2>Checklist</h2><ul id="lista"></ul>`);
  desuscribir.push(onSnapshot(collection(db, "checklist"), (s) => {
    $("lista").innerHTML = s.docs
      .filter((d) => d.data().cargo === perfil.cargo || perfil.rol === "admin")
      .map((d) => `<li>
          <label><input type="checkbox" data-id="${d.id}" ${d.data().hecho ? "checked" : ""}>
          ${escapar(d.data().actividad)} (${escapar(d.data().hora)})</label></li>`).join("");
    document.querySelectorAll("#lista input").forEach((cb) =>
      cb.onchange = () => updateDoc(doc(db, "checklist", cb.dataset.id),
        { hecho: cb.checked, hechoPor: perfil.nombre }));
  }));
}

// ---------- INVENTARIO (consumo diario y pedidos) ----------
function inventario() {
  limpiar(`<h2>Inventario</h2>
    <form id="f"><input id="prod" placeholder="Producto">
    <input id="cant" type="number" placeholder="Cantidad"><input id="min" type="number" placeholder="Mínimo">
    <button>Guardar</button></form>
    <ul id="lista"></ul>
    <h3>Pedido sugerido</h3><ul id="pedido"></ul>`);
  $("f").onsubmit = async (e) => {
    e.preventDefault();
    await addDoc(collection(db, "inventario"),
      { producto: $("prod").value, cantidad: Number($("cant").value), minimo: Number($("min").value) });
    e.target.reset();
  };
  desuscribir.push(onSnapshot(collection(db, "inventario"), (s) => {
    const items = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    $("lista").innerHTML = items.map((i) =>
      `<li>${escapar(i.producto)}: ${i.cantidad} ${i.cantidad <= i.minimo ? "⚠️ bajo" : ""}</li>`).join("");
    $("pedido").innerHTML = items.filter((i) => i.cantidad <= i.minimo)
      .map((i) => `<li>Pedir: ${escapar(i.producto)}</li>`).join("") || "<li>Nada por pedir</li>";
  }));
}

// ---------- CIERRE DE CAJA ----------
function cajero() {
  limpiar(`<h2>Cierre de caja</h2>
    <form id="f">
      <label>Efectivo según POS <input id="pos" type="number"></label>
      <label>Efectivo contado <input id="contado" type="number"></label>
      <label>Transferencias POS <input id="tpos" type="number"></label>
      <label>Transferencias banco <input id="tbanco" type="number"></label>
      <label>Datáfono <input id="datafono" type="number"></label>
      <label>Gastos <input id="gastos" type="number"></label>
      <label>Nota / foto (URL) <input id="nota"></label>
      <button>Guardar cierre</button>
    </form>
    <p id="resumen"></p>`);
  $("f").onsubmit = async (e) => {
    e.preventDefault();
    const v = (id) => Number($(id).value || 0);
    const variacion = {
      efectivo: v("contado") - v("pos"),
      transferencias: v("tbanco") - v("tpos")
    };
    await addDoc(collection(db, "cierres"), {
      fecha: new Date().toISOString().slice(0, 10),
      pos: v("pos"), contado: v("contado"), tpos: v("tpos"), tbanco: v("tbanco"),
      datafono: v("datafono"), gastos: v("gastos"), nota: $("nota").value,
      variacion, cajero: perfil.nombre, creado: serverTimestamp()
    });
    $("resumen").textContent = `Guardado. Variación efectivo: ${variacion.efectivo}, transferencias: ${variacion.transferencias}`;
    e.target.reset();
  };
}

// ---------- FACTURAS ----------
function facturas() {
  limpiar(`<h2>Facturas del día</h2>
    <form id="f">
      <input id="prov" placeholder="Proveedor">
      <input id="valor" type="number" placeholder="Valor">
      <label><input id="pagada" type="checkbox"> Ya pagada</label>
      <button>Registrar</button>
    </form>
    <ul id="lista"></ul>`);
  $("f").onsubmit = async (e) => {
    e.preventDefault();
    await addDoc(collection(db, "facturas"), {
      fecha: new Date().toISOString().slice(0, 10),
      proveedor: $("prov").value, valor: Number($("valor").value),
      pagada: $("pagada").checked, cargadaPor: perfil.nombre
    });
    e.target.reset();
  };
  desuscribir.push(onSnapshot(collection(db, "facturas"), (s) => {
    $("lista").innerHTML = s.docs.map((d) => {
      const f = d.data();
      return `<li>${escapar(f.fecha)} · ${escapar(f.proveedor)} · ${f.valor} ${f.pagada ? "✔" : ""}</li>`;
    }).join("");
  }));
}

// ---------- NÓMINA QUINCENAL ----------
// Actualiza este valor con el auxilio de transporte vigente
const AUXILIO_MENSUAL = 0;
const SIGNO = { bono: 1, horaExtra: 1, descuento: -1, prestamo: -1 };

const diasMes = (a, m) => new Date(a, m, 0).getDate();
const hoyISO = () => new Date().toISOString().slice(0, 10);
const pesos = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("es-CO");

function periodoActual() {
  const d = new Date();
  const q = d.getDate() <= 15 ? "Q1" : "Q2";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${q}`;
}

function rangoQuincena(periodo) {
  const [a, m, q] = periodo.split("-");
  const mes = String(m).padStart(2, "0");
  const ini = q === "Q1" ? `${a}-${mes}-01` : `${a}-${mes}-16`;
  const fin = q === "Q1" ? `${a}-${mes}-15` : `${a}-${mes}-${diasMes(Number(a), Number(m))}`;
  return { ini, fin };
}

async function cargarEmpleados() {
  const s = await getDocs(collection(db, "empleados"));
  return s.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.activo !== false)
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}

async function nomina() {
  limpiar(`<h2>Nómina quincenal</h2>
    <label>Quincena <select id="periodo"></select></label>
    <nav class="sub">
      <button data-t="liq">Liquidación</button>
      <button data-t="prop">Propinas</button>
      <button data-t="nov">Novedades</button>
      <button data-t="emp">Empleados</button>
    </nav>
    <div id="sub"></div>`);
  const sel = $("periodo");
  const actual = periodoActual();
  const anio = Number(actual.split("-")[0]);
  for (const y of [anio - 1, anio])
    for (let m = 1; m <= 12; m++)
      for (const q of ["Q1", "Q2"]) {
        const v = `${y}-${String(m).padStart(2, "0")}-${q}`;
        sel.insertAdjacentHTML("beforeend", `<option value="${v}">${v}</option>`);
      }
  sel.value = actual;

  let vista = "liq";
  const vistas = { liq: vistaLiquidacion, prop: vistaPropinas, nov: vistaNovedades, emp: vistaEmpleados };
  const pintar = () => vistas[vista](sel.value, $("sub"));
  document.querySelectorAll(".sub button").forEach((b) =>
    b.onclick = () => { vista = b.dataset.t; pintar(); });
  sel.onchange = pintar;
  pintar();
}

// ----- Empleados -----
async function vistaEmpleados(periodo, sub) {
  const lista = await cargarEmpleados();
  sub.innerHTML = `<h3>Empleados</h3>
    <form id="fe">
      <input id="e-nombre" placeholder="Nombre" required>
      <input id="e-cargo" placeholder="Cargo">
      <input id="e-salario" type="number" placeholder="Salario mensual">
      <label><input id="e-propina" type="checkbox" checked> Tiene derecho a propina</label>
      <label><input id="e-aux" type="checkbox" checked> Recibe auxilio de transporte</label>
      <button>Guardar empleado</button>
    </form>
    <ul>${lista.map((e) => `<li>${escapar(e.nombre)} · ${escapar(e.cargo)} · ${pesos(e.salario)}
      <button class="mini" data-baja="${e.id}">Desactivar</button></li>`).join("")}</ul>`;

  $("fe").onsubmit = async (ev) => {
    ev.preventDefault();
    await addDoc(collection(db, "empleados"), {
      nombre: $("e-nombre").value.trim(),
      cargo: $("e-cargo").value.trim(),
      salario: Number($("e-salario").value || 0),
      propina: $("e-propina").checked,
      auxilio: $("e-aux").checked,
      activo: true
    });
    vistaEmpleados(periodo, sub);
  };
  sub.querySelectorAll("[data-baja]").forEach((b) => b.onclick = async () => {
    await updateDoc(doc(db, "empleados", b.dataset.baja), { activo: false });
    vistaEmpleados(periodo, sub);
  });
}

// ----- Propinas (reparto diario entre quienes trabajaron) -----
async function vistaPropinas(periodo, sub) {
  const emp = (await cargarEmpleados()).filter((e) => e.propina);
  sub.innerHTML = `<h3>Propinas del día</h3>
    <form id="fp">
      <label>Fecha <input id="p-fecha" type="date" value="${hoyISO()}"></label>
      <label>Total de propina <input id="p-total" type="number" required></label>
      <p>Quiénes trabajaron (con derecho a propina):</p>
      ${emp.map((e) => `<label><input type="checkbox" class="p-quien" value="${e.id}" checked>
        ${escapar(e.nombre)}</label>`).join("")}
      <button>Registrar propina</button>
    </form>`;

  $("fp").onsubmit = async (ev) => {
    ev.preventDefault();
    const marcados = [...document.querySelectorAll(".p-quien:checked")].map((c) => c.value);
    const total = Number($("p-total").value || 0);
    if (!marcados.length || total <= 0) return alert("Revisa el total y marca al menos una persona");

    const parte = Math.floor(total / marcados.length);
    const reparto = {};
    marcados.forEach((id) => reparto[id] = parte);
    reparto[marcados[0]] += total - parte * marcados.length; // el residuo va a la primera persona

    await addDoc(collection(db, "propinas"), {
      fecha: $("p-fecha").value, total, reparto, creado: serverTimestamp()
    });
    vistaPropinas(periodo, sub);
  };
}

// ----- Novedades (bonos, horas extra, descuentos, préstamos) -----
async function vistaNovedades(periodo, sub) {
  const emp = await cargarEmpleados();
  const s = await getDocs(query(collection(db, "novedades"), where("periodo", "==", periodo)));
  const items = s.docs.map((d) => ({ id: d.id, ...d.data() }));
  const nombre = (id) => emp.find((e) => e.id === id)?.nombre ?? "(inactivo)";

  sub.innerHTML = `<h3>Novedades de la quincena</h3>
    <form id="fn">
      <select id="n-emp">${emp.map((e) => `<option value="${e.id}">${escapar(e.nombre)}</option>`).join("")}</select>
      <select id="n-tipo">
        <option value="bono">Bonificación (+)</option>
        <option value="horaExtra">Horas extra (+)</option>
        <option value="descuento">Descuento (-)</option>
        <option value="prestamo">Préstamo / cuota (-)</option>
      </select>
      <input id="n-valor" type="number" placeholder="Valor" required>
      <input id="n-nota" placeholder="Nota">
      <button>Agregar novedad</button>
    </form>
    <ul>${items.map((i) => `<li>${escapar(nombre(i.empleadoId))} · ${i.tipo} · ${pesos(i.valor)} · ${escapar(i.nota)}
      <button class="mini" data-del="${i.id}">Quitar</button></li>`).join("")}</ul>`;

  $("fn").onsubmit = async (ev) => {
    ev.preventDefault();
    await addDoc(collection(db, "novedades"), {
      periodo,
      empleadoId: $("n-emp").value,
      tipo: $("n-tipo").value,
      valor: Number($("n-valor").value || 0),
      nota: $("n-nota").value
    });
    vistaNovedades(periodo, sub);
  };
  sub.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    await deleteDoc(doc(db, "novedades", b.dataset.del));
    vistaNovedades(periodo, sub);
  });
}

// ----- Liquidación -----
async function vistaLiquidacion(periodo, sub) {
  const { ini, fin } = rangoQuincena(periodo);
  const emp = await cargarEmpleados();
  const [props, novs] = await Promise.all([
    getDocs(query(collection(db, "propinas"), where("fecha", ">=", ini), where("fecha", "<=", fin))),
    getDocs(query(collection(db, "novedades"), where("periodo", "==", periodo)))
  ]);
  const novedades = novs.docs.map((d) => d.data());

  const filas = emp.map((e) => {
    const base = (e.salario || 0) / 2;
    const aux = e.auxilio ? AUXILIO_MENSUAL / 2 : 0;
    const propina = props.docs.reduce((s, d) => s + (d.data().reparto?.[e.id] || 0), 0);
    const ajustes = novedades.filter((n) => n.empleadoId === e.id)
      .reduce((s, n) => s + SIGNO[n.tipo] * (n.valor || 0), 0);
    return { e, base, aux, propina, ajustes, neto: base + aux + propina + ajustes };
  });

  sub.innerHTML = `<h3>Liquidación</h3>
    <p>Del ${ini} al ${fin}</p>
    <table>
      <tr><th>Nombre</th><th>Base</th><th>Aux.</th><th>Propina</th><th>Ajustes</th><th>Neto</th></tr>
      ${filas.map((f) => `<tr><td>${escapar(f.e.nombre)}</td><td>${pesos(f.base)}</td>
        <td>${pesos(f.aux)}</td><td>${pesos(f.propina)}</td><td>${pesos(f.ajustes)}</td>
        <td><b>${pesos(f.neto)}</b></td></tr>`).join("")}
    </table>
    <p>Total a pagar: <b>${pesos(filas.reduce((s, f) => s + f.neto, 0))}</b></p>
    <p class="nota">Cálculo simple. Antes de pagar, confirma con tu contador los aportes de salud, pensión y prestaciones.</p>`;
}

// ---------- MÓDULOS PENDIENTES ----------
function contable(){ limpiar("<h2>Contable</h2><p>Próxima versión.</p>"); }
function ajustes() { limpiar("<h2>Ajustes</h2><p>Categorías, productos, empleados y cargos (próxima versión).</p>"); }
