-- =====================================================================
--  2026-12-21 · Sesiones revocables, último acceso y fecha de baja de alumnos
--  - admins.token_version: sube al cerrar sesión, cambiar o restablecer la contraseña, desactivar
--    la cuenta o "Cerrar todas las sesiones"; authenticate rechaza los JWT con otra versión.
--  - admins.ultimo_acceso: se guarda en cada inicio de sesión (lista de Cuentas).
--  - alumnos.baja_en: cuándo se dio de baja. Los reportes conservan a los dados de baja que
--    estuvieron activos en el rango, marcados como "baja", y no les cuentan faltas después.
--  Se puede correr más de una vez: columnas con comprobación previa y DROP PROCEDURE IF EXISTS.
--  Igual a lo que trae database/schema.sql. La aplica deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-21_sesiones_y_bajas.sql
-- =====================================================================

-- Agrega una columna solo si no existe (MySQL 8 no tiene ADD COLUMN IF NOT EXISTS).
DROP PROCEDURE IF EXISTS `aqr_tmp_agregar_columna`;
DELIMITER ;;
CREATE PROCEDURE `aqr_tmp_agregar_columna`(IN p_tabla VARCHAR(64), IN p_columna VARCHAR(64), IN p_definicion VARCHAR(255))
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
                   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tabla AND COLUMN_NAME = p_columna) THEN
        SET @aqr_sql = CONCAT('ALTER TABLE `', p_tabla, '` ADD COLUMN `', p_columna, '` ', p_definicion);
        PREPARE aqr_stmt FROM @aqr_sql;
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
    END IF;
END ;;
DELIMITER ;

CALL aqr_tmp_agregar_columna('admins', 'token_version', 'int NOT NULL DEFAULT ''0'' AFTER `password_cambiado_en`');
CALL aqr_tmp_agregar_columna('admins', 'ultimo_acceso', 'datetime DEFAULT NULL AFTER `token_version`');
CALL aqr_tmp_agregar_columna('alumnos', 'baja_en', 'datetime DEFAULT NULL AFTER `activo`');
DROP PROCEDURE IF EXISTS `aqr_tmp_agregar_columna`;

-- Los que ya estaban dados de baja: la mejor fecha conocida es su última modificación.
UPDATE alumnos SET baja_en = actualizado_en WHERE activo = FALSE AND baja_en IS NULL;

-- ---------- Cuentas y sesiones ----------
DROP PROCEDURE IF EXISTS `sp_obtener_admin_por_id`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_id`(
    IN p_id INT
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version,
           UNIX_TIMESTAMP(password_cambiado_en) AS password_cambiado_ts
    FROM admins
    WHERE id = p_id;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_obtener_admin_por_email`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_email`(
    IN p_email VARCHAR(150)
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version
    FROM admins
    WHERE email = p_email
    LIMIT 1;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_admins`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_admins`()
BEGIN
    SELECT id, nombre, email, rol, activo, creado_en, password_cambiado_en, ultimo_acceso
    FROM admins
    ORDER BY rol, nombre;
END ;;
DELIMITER ;

-- Cambiar la contraseña cierra todas las sesiones de la cuenta.
DROP PROCEDURE IF EXISTS `sp_cambiar_password_admin`;
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_password_admin`(
    IN p_id INT,
    IN p_password_hash VARCHAR(255)
)
BEGIN
    UPDATE admins
    SET password_hash = p_password_hash, password_cambiado_en = NOW(), token_version = token_version + 1
    WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;

-- Desactivar la cuenta también cierra sus sesiones.
DROP PROCEDURE IF EXISTS `sp_cambiar_estado_admin`;
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_estado_admin`(
    IN p_id INT,
    IN p_activo BOOLEAN
)
BEGIN
    UPDATE admins
    SET activo = p_activo, token_version = token_version + IF(p_activo, 0, 1)
    WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_revocar_sesiones_admin`;
DELIMITER ;;
CREATE PROCEDURE `sp_revocar_sesiones_admin`(
    IN p_id INT
)
BEGIN
    UPDATE admins SET token_version = token_version + 1 WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_registrar_acceso_admin`;
DELIMITER ;;
CREATE PROCEDURE `sp_registrar_acceso_admin`(
    IN p_id INT
)
BEGIN
    UPDATE admins SET ultimo_acceso = NOW() WHERE id = p_id;
END ;;
DELIMITER ;

-- ---------- Alumnos y bajas ----------
DROP PROCEDURE IF EXISTS `sp_listar_alumnos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_alumnos`()
BEGIN
    SELECT a.id, a.nombre, a.grado, a.foto_url, a.activo, a.baja_en,
           COUNT(t.id_padre) AS total_tutores,
           CAST(COALESCE(SUM(p.telegram_vinculado), 0) AS UNSIGNED) AS tutores_con_telegram,
           GROUP_CONCAT(p.nombre ORDER BY p.nombre SEPARATOR ', ') AS tutores
    FROM alumnos a
    LEFT JOIN alumno_tutores t ON t.id_alumno = a.id
    LEFT JOIN padres p ON p.id = t.id_padre
    GROUP BY a.id
    ORDER BY a.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_historial_asistencias`;
DELIMITER ;;
CREATE PROCEDURE `sp_historial_asistencias`(
    IN p_id_alumno INT,
    IN p_fecha_inicio DATE,
    IN p_fecha_fin DATE
)
BEGIN
    SELECT asi.id, asi.id_alumno, a.nombre AS alumno, a.grado, a.activo, asi.tipo, asi.estado,
           TIME_FORMAT(asi.hora_programada, '%H:%i') AS hora_programada, asi.fecha_hora
    FROM asistencias asi
    JOIN alumnos a ON a.id = asi.id_alumno
    WHERE (p_id_alumno IS NULL OR asi.id_alumno = p_id_alumno)
      AND DATE(asi.fecha_hora) BETWEEN p_fecha_inicio AND p_fecha_fin
    ORDER BY asi.fecha_hora DESC;
END ;;
DELIMITER ;

-- Incluye a los dados de baja que estuvieron activos en el rango (activo = 0); sus días de clase
-- terminan el día de la baja (ese día cuenta, con asistencia si entró).
DROP PROCEDURE IF EXISTS `sp_reporte_asistencia`;
DELIMITER ;;
CREATE PROCEDURE `sp_reporte_asistencia`(
    IN p_desde DATE,
    IN p_hasta DATE,
    IN p_id_alumno INT
)
BEGIN
    DECLARE v_tolerancia INT;
    SELECT tolerancia_minutos INTO v_tolerancia FROM configuracion WHERE id = 1;
    -- fechas_falta: hasta 366 fechas de 12 bytes; el límite por defecto (1024) la cortaba en la 86.
    SET SESSION group_concat_max_len = 8192;

    WITH RECURSIVE dias AS (
        SELECT p_desde AS fecha
        UNION ALL
        SELECT fecha + INTERVAL 1 DAY FROM dias WHERE fecha < LEAST(p_hasta, CURDATE())
    ),
    clases AS (
        SELECT fecha FROM dias
        WHERE fecha <= CURDATE()
          AND fn_motivo_sin_clases(fecha) IS NULL
          AND (fecha < CURDATE() OR NOW() >= TIMESTAMP(fecha, fn_hora_entrada(fecha)) + INTERVAL v_tolerancia MINUTE)
    )
    SELECT a.id, a.nombre, a.grado, a.activo, DATE_FORMAT(a.baja_en, '%Y-%m-%d') AS baja_en,
           COUNT(c.fecha) AS dias_clase,
           COUNT(e.id) AS asistencias,
           CAST(COALESCE(SUM(e.estado = 'puntual'), 0) AS UNSIGNED) AS puntuales,
           CAST(COALESCE(SUM(e.estado = 'retardo'), 0) AS UNSIGNED) AS retardos,
           COUNT(c.fecha) - COUNT(e.id) AS faltas,
           CAST(COALESCE(SUM(s.estado = 'anticipada'), 0) AS UNSIGNED) AS salidas_anticipadas,
           GROUP_CONCAT(IF(c.fecha IS NOT NULL AND e.id IS NULL, DATE_FORMAT(c.fecha, '%Y-%m-%d'), NULL) ORDER BY c.fecha SEPARATOR ', ') AS fechas_falta
    FROM alumnos a
    LEFT JOIN clases c ON c.fecha >= DATE(a.creado_en) AND (a.baja_en IS NULL OR c.fecha <= DATE(a.baja_en))
    LEFT JOIN asistencias e ON e.id_alumno = a.id AND e.tipo = 'entrada'
         AND e.fecha_hora >= c.fecha AND e.fecha_hora < c.fecha + INTERVAL 1 DAY
    LEFT JOIN asistencias s ON s.id_alumno = a.id AND s.tipo = 'salida'
         AND s.fecha_hora >= c.fecha AND s.fecha_hora < c.fecha + INTERVAL 1 DAY
    WHERE (a.activo = TRUE OR (a.baja_en IS NOT NULL AND DATE(a.baja_en) >= p_desde AND DATE(a.creado_en) <= p_hasta))
      AND (p_id_alumno IS NULL OR a.id = p_id_alumno)
    GROUP BY a.id
    ORDER BY a.grado, a.nombre;
END ;;
DELIMITER ;

-- Reporte de calificaciones: también los dados de baja que tienen calificaciones en el ciclo.
DROP PROCEDURE IF EXISTS `sp_reporte_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_reporte_calificaciones`(IN p_grado VARCHAR(20), IN p_id_ciclo INT)
BEGIN
    SELECT id, nombre FROM ciclos WHERE id = p_id_ciclo;

    SELECT a.id, a.nombre, TRIM(a.grado) AS grado, a.activo
    FROM alumnos a
    WHERE TRIM(a.grado) = p_grado
      AND (a.activo = TRUE OR EXISTS (SELECT 1 FROM calificaciones k
                                      JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                                      WHERE k.id_alumno = a.id))
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    WHERE (m.activo = TRUE AND EXISTS (SELECT 1 FROM materia_grupos g WHERE g.id_materia = m.id AND g.grado = p_grado))
       OR EXISTS (SELECT 1 FROM calificaciones k
                  JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                  JOIN alumnos a ON a.id = k.id_alumno AND TRIM(a.grado) = p_grado
                  WHERE k.id_materia = m.id)
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, p.numero, k.calificacion
    FROM calificaciones k
    JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
    JOIN alumnos a ON a.id = k.id_alumno AND TRIM(a.grado) = p_grado;
END ;;
DELIMITER ;
