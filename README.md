## CAP Demo (App A y App B)

Proyecto mínimo para explicar el Teorema CAP con dos aplicaciones:

- App A (observador): Muestra errores de C, A y P por separado.
- App B (inductor): Genera y detiene errores de forma controlada.

Servicios en Docker Compose:
- Postgres (CA), MongoDB CP (réplica set 1 nodo), MongoDB AP (standalone)
- App A en puerto 3000
- App B en puerto 4000

### Requisitos
- Docker y Docker Compose instalados.

### Cómo ejecutar
1. En la raíz del proyecto, construir e iniciar:
   ```bash
   docker compose up --build
   ```
2. Espera a que inicialicen las bases y las apps:
   - App A: `http://localhost:3000`
   - App B: `http://localhost:4000`

### Uso
1. Abre App B (`http://localhost:4000`) y usa los botones:
   - Bloquear Disponibilidad: inicia un `LOCK` en Postgres; App A deberá fallar en su prueba de A.
   - Romper Consistencia: inicia bucles de updates no atómicos en Mongo AP; App A detectará que la suma != 100.
   - Simular Partición: activa una bandera compartida; App A reportará error de P hacia Mongo AP.

2. En App A (`http://localhost:3000`), usa los botones para verificar:
   - Consistency: lee cuentas en Mongo AP y valida que la suma total sea 100.
   - Availability: inserta en Postgres con timeout corto (2s). Si hay lock activo, falla con 503.
   - Partition: intenta escribir en Mongo AP; si la partición simulada está activa, falla con 504.

3. Desde App B, puedes detener cada experimento con su botón correspondiente.

### Notas técnicas
- Mongo CP: se inicia como réplica set de 1 nodo; App A intenta `rs.initiate()` si no existe.
- El flag de partición se comparte mediante un volumen (`/shared/state/partition_ap_on`).
- Es un demo didáctico: los errores de C/A/P están simplificados y controlados.


