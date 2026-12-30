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
  asistencia:  { titulo: "Asistencia",  roles: ["admin", "encargado", "empleado"] },
  checklist:   { titulo: "Checklist",   roles: ["admin", "encargado", "empleado"] },
  inventario:  { titulo: "Inventario",  roles: ["admin", "encargado"] },
  cajero:      { titulo: "Cierre de caja", roles: ["admin", "encargado", "cajero"] },
  facturas:    { titulo: "Facturas",    roles: ["admin", "encargado", "cajero"] },
  nomina:      { titulo: "Nómina",      roles: ["admin"] },
  contable:    { titulo: "Contable",    roles: ["admin"] },
  ajustes:     { titulo: "Ajustes",     roles: ["admin"] }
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

// ---------- MÓDULOS PENDIENTES (esqueleto) ----------
function nomina()  { limpiar("<h2>Nómina quincenal</h2><p>Próxima versión.</p>"); }
function contable(){ limpiar("<h2>Contable</h2><p>Próxima versión.</p>"); }
function ajustes() { limpiar("<h2>Ajustes</h2><p>Categorías, productos, empleados y cargos (próxima versión).</p>"); }
