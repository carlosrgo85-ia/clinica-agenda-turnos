/** Datos fijos del entorno de los recorridos: la base se rehace en cada corrida, así que no hay nada que limpiar. */
export const PUERTO = 3100;
export const URL_BASE = `http://localhost:${PUERTO}`;
export const NOMBRE_BASE = "clinica_e2e";

export const SUPER = { email: "super@e2e.test", password: "Contrasena-E2E-123", name: "Super E2E" };
export const ADMIN = { email: "admin@e2e.test", password: "Contrasena-E2E-123", name: "Admin E2E" };

export const CLINICA = { nombre: "Clínica E2E", phoneNumberId: "e2e-0001" };
export const PROFESIONAL = "Gómez";
export const SERVICIO = "Limpieza";
export const PACIENTE = { nombre: "Lucía", apellido: "Pérez", telefono: "5215512340001" };

/** Dónde guarda cada rol su sesión (cookie) después de iniciar sesión una vez. */
export const SESION_ADMIN = "e2e/.auth/admin.json";
export const SESION_SUPER = "e2e/.auth/super.json";
