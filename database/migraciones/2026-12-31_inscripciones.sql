-- =====================================================================
--  2026-12-31 · Grupo del alumno por semestre (tabla inscripciones)
--  - alumnos.id_grupo es el grupo de HOY y cambia al promover; las boletas, reportes, PDF, captura y el
--    portal de un semestre pasado deben usar el grupo de ESE semestre. inscripciones guarda
--    (alumno, semestre, grupo).
--  - Llenado inicial (datos existentes):
--    1. Por cada alumno y semestre en el que tiene calificaciones: el grupo al que estaban asignadas
--       esas materias en ese semestre (ciclo_materias; el que más coincide, y en empate su grupo de hoy).
--       Si ninguna coincide, su grupo de hoy.
--    2. sp_sincronizar_inscripciones: los alumnos activos con grupo, en el semestre actual y los próximos,
--       con su grupo de hoy (los que ya tienen calificaciones ahí conservan el del paso 1).
--  - De aquí en adelante: sp_inscribir_alumnos al dar de alta, editar el grupo, mover o promover (y el backend al
--    reactivar); sp_sincronizar_inscripciones al crear un semestre o cambiar su estado. Mover o editar el grupo es una
--    corrección y también cambia el grupo del semestre actual; promover lo conserva si ya hay calificaciones ahí.
--    sp_mover_alumnos recibe un tercer parámetro (p_promocion). Se borra con el alumno (limpieza de datos).
--  Se puede correr más de una vez. Igual a lo que trae database/schema.sql. La aplica
--  deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-31_inscripciones.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS `inscripciones` (
  `id_alumno` int NOT NULL,
  `id_ciclo` int NOT NULL,
  `id_grupo` int NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_alumno`,`id_ciclo`),
  KEY `idx_inscripciones_ciclo_grupo` (`id_ciclo`,`id_grupo`),
  KEY `fk_inscripciones_grupo` (`id_grupo`),
  CONSTRAINT `fk_inscripciones_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_inscripciones_ciclo` FOREIGN KEY (`id_ciclo`) REFERENCES `ciclos` (`id`),
  CONSTRAINT `fk_inscripciones_grupo` FOREIGN KEY (`id_grupo`) REFERENCES `grupos` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

DROP PROCEDURE IF EXISTS `sp_inscribir_alumnos`;
DELIMITER ;;
-- Inscribe a estos alumnos (activos y con grupo) en el semestre actual y los próximos con su grupo de hoy.
-- Si ya estaban inscritos: en los próximos siempre se actualiza; en el actual, solo si no tienen calificaciones
-- ahí o si p_corregir_actual (cambio de grupo explícito: editar al alumno o mover). Solo bloquea sus filas.
CREATE PROCEDURE `sp_inscribir_alumnos`(IN p_alumnos JSON, IN p_corregir_actual BOOLEAN)
BEGIN
    INSERT INTO inscripciones (id_alumno, id_ciclo, id_grupo)
    SELECT * FROM (
        SELECT a.id AS n_alumno, c.id AS n_ciclo, a.id_grupo AS n_grupo
        FROM JSON_TABLE(p_alumnos, '$[*]' COLUMNS (id INT PATH '$' ERROR ON ERROR)) AS j
        JOIN alumnos a ON a.id = j.id
        JOIN ciclos c ON c.estado IN ('actual', 'proximo')
        WHERE a.activo = TRUE AND a.id_grupo IS NOT NULL
    ) AS n
    ON DUPLICATE KEY UPDATE id_grupo = IF(
        p_corregir_actual
            OR NOT EXISTS (SELECT 1 FROM calificaciones k JOIN periodos p ON p.id = k.id_periodo
                           WHERE k.id_alumno = n.n_alumno AND p.id_ciclo = n.n_ciclo),
        n.n_grupo, inscripciones.id_grupo);
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_sincronizar_inscripciones`;
DELIMITER ;;
-- Inscribe a los alumnos activos con grupo en el semestre actual y en los próximos, con su grupo de hoy.
-- Si ya estaba inscrito, su grupo se actualiza solo mientras no tenga calificaciones en ese semestre (después
-- queda fijo: el grupo de un semestre es en el que se le calificó). No toca los terminados ni a los de baja.
-- La llaman los SP que crean o cambian semestres (para un alumno: sp_inscribir_alumnos); se puede llamar las veces que sea.
CREATE PROCEDURE `sp_sincronizar_inscripciones`()
BEGIN
    INSERT INTO inscripciones (id_alumno, id_ciclo, id_grupo)
    SELECT * FROM (
        SELECT a.id AS n_alumno, c.id AS n_ciclo, a.id_grupo AS n_grupo
        FROM alumnos a JOIN ciclos c ON c.estado IN ('actual', 'proximo')
        WHERE a.activo = TRUE AND a.id_grupo IS NOT NULL
    ) AS n
    ON DUPLICATE KEY UPDATE id_grupo = IF(
        EXISTS (SELECT 1 FROM calificaciones k JOIN periodos p ON p.id = k.id_periodo
                WHERE k.id_alumno = n.n_alumno AND p.id_ciclo = n.n_ciclo),
        inscripciones.id_grupo, n.n_grupo);
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_crear_alumno`;
DELIMITER ;;
CREATE PROCEDURE `sp_crear_alumno`(
    IN p_nombre VARCHAR(150),
    IN p_id_grupo INT,
    IN p_foto_url VARCHAR(500),
    IN p_qr_token VARCHAR(100)
)
BEGIN
    DECLARE v_grupo VARCHAR(20) DEFAULT NULL;
    DECLARE v_id INT;
    IF p_id_grupo IS NOT NULL THEN
        SELECT nombre INTO v_grupo FROM grupos WHERE id = p_id_grupo AND activo = TRUE;
        IF v_grupo IS NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El grupo no existe o está desactivado';
        END IF;
    END IF;

    -- grado: copia del nombre del grupo (compatibilidad; se quitará en una migración posterior).
    INSERT INTO alumnos (nombre, id_grupo, grado, foto_url, qr_token)
    VALUES (p_nombre, p_id_grupo, v_grupo, p_foto_url, p_qr_token);
    SET v_id = LAST_INSERT_ID();
    CALL sp_inscribir_alumnos(JSON_ARRAY(v_id), FALSE);

    SELECT v_id AS id_alumno;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_actualizar_alumno`;
DELIMITER ;;
CREATE PROCEDURE `sp_actualizar_alumno`(
    IN p_id INT,
    IN p_nombre VARCHAR(150),
    IN p_id_grupo INT,
    IN p_foto_url VARCHAR(500)
)
BEGIN
    DECLARE v_grupo VARCHAR(20) DEFAULT NULL;
    DECLARE v_actual INT DEFAULT NULL;
    SELECT id_grupo INTO v_actual FROM alumnos WHERE id = p_id;
    IF p_id_grupo IS NOT NULL THEN
        -- Puede quedarse en su grupo aunque esté desactivado; para cambiarlo, el nuevo debe estar activo.
        SELECT nombre INTO v_grupo FROM grupos
        WHERE id = p_id_grupo AND (activo = TRUE OR id = v_actual);
        IF v_grupo IS NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El grupo no existe o está desactivado';
        END IF;
    END IF;

    UPDATE alumnos
    SET nombre = p_nombre,
        id_grupo = p_id_grupo,
        -- Sin grupo (texto que la migración no entendió): se conserva el texto como pista.
        grado = IF(p_id_grupo IS NULL, grado, v_grupo),
        foto_url = COALESCE(p_foto_url, foto_url)
    WHERE id = p_id;
    -- Cambiarle el grupo es una corrección: también cambia su grupo del semestre actual (aunque ya tenga
    -- calificaciones). Sin cambio de grupo solo se completa lo que falte.
    CALL sp_inscribir_alumnos(JSON_ARRAY(p_id), NOT (p_id_grupo <=> v_actual));
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_mover_alumnos`;
DELIMITER ;;
-- p_promocion: FALSE = mover (corrección: también cambia su grupo del semestre actual aunque ya tenga
-- calificaciones); TRUE = promover (cambio de semestre: quien ya tiene calificaciones en el semestre actual
-- conserva ese grupo ahí). Devuelve movidos y conservan_grupo (los que siguen en otro grupo en el actual).
CREATE PROCEDURE `sp_mover_alumnos`(IN p_alumnos JSON, IN p_id_grupo INT, IN p_promocion BOOLEAN)
BEGIN
    DECLARE v_grupo VARCHAR(20) DEFAULT NULL;
    DECLARE v_movidos INT;
    DECLARE v_conservan INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;
    SELECT nombre INTO v_grupo FROM grupos WHERE id = p_id_grupo AND activo = TRUE;
    IF v_grupo IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El grupo no existe o está desactivado';
    END IF;
    IF EXISTS (SELECT 1 FROM JSON_TABLE(p_alumnos, '$[*]' COLUMNS (id INT PATH '$' ERROR ON ERROR)) AS j
               LEFT JOIN alumnos a ON a.id = j.id WHERE a.id IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Un alumno elegido no existe';
    END IF;
    START TRANSACTION;
    UPDATE alumnos a
    JOIN JSON_TABLE(p_alumnos, '$[*]' COLUMNS (id INT PATH '$' ERROR ON ERROR)) AS j ON j.id = a.id
    SET a.id_grupo = p_id_grupo, a.grado = v_grupo;
    SET v_movidos = ROW_COUNT();
    CALL sp_inscribir_alumnos(p_alumnos, NOT p_promocion);
    SELECT COUNT(*) INTO v_conservan
    FROM JSON_TABLE(p_alumnos, '$[*]' COLUMNS (id INT PATH '$' ERROR ON ERROR)) AS j
    JOIN inscripciones i ON i.id_alumno = j.id
    JOIN ciclos c ON c.id = i.id_ciclo AND c.estado = 'actual'
    WHERE i.id_grupo <> p_id_grupo;
    SELECT v_movidos AS movidos, v_conservan AS conservan_grupo;
    COMMIT;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_crear_semestre`;
DELIMITER ;;
-- Crea un semestre con sus 3 parciales abiertos. p_copiar_de: semestre del que se copian las materias
-- activas asignadas a grupos activos (NULL = vacío). p_actual: queda como actual y el anterior pasa a
-- terminado (en la misma transacción); si no, queda como próximo.
CREATE PROCEDURE `sp_crear_semestre`(
    IN p_nombre VARCHAR(60),
    IN p_inicio DATE,
    IN p_fin DATE,
    IN p_copiar_de INT,
    IN p_actual BOOLEAN
)
BEGIN
    DECLARE v_id INT;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    IF p_fin <= p_inicio THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La fecha de fin debe ser posterior a la de inicio';
    END IF;
    IF p_copiar_de IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ciclos WHERE id = p_copiar_de) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El semestre del que se copian las materias no existe';
    END IF;

    START TRANSACTION;
    IF p_actual THEN
        UPDATE ciclos SET estado = 'terminado' WHERE estado = 'actual';
    END IF;
    INSERT INTO ciclos (nombre, fecha_inicio, fecha_fin, estado)
    VALUES (p_nombre, p_inicio, p_fin, IF(p_actual, 'actual', 'proximo'));
    SET v_id = LAST_INSERT_ID();
    INSERT INTO periodos (id_ciclo, numero, nombre) VALUES
        (v_id, 1, 'Parcial 1'), (v_id, 2, 'Parcial 2'), (v_id, 3, 'Parcial 3');
    IF p_copiar_de IS NOT NULL THEN
        INSERT INTO ciclo_materias (id_ciclo, id_materia, id_grupo)
        SELECT v_id, cm.id_materia, cm.id_grupo
        FROM ciclo_materias cm
        JOIN materias m ON m.id = cm.id_materia AND m.activo = TRUE
        JOIN grupos g ON g.id = cm.id_grupo AND g.activo = TRUE
        WHERE cm.id_ciclo = p_copiar_de;
    END IF;
    CALL sp_sincronizar_inscripciones();
    COMMIT;

    SELECT v_id AS id_ciclo;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_guardar_semestre`;
DELIMITER ;;
-- Edita nombre, fechas o estado (NULL conserva el valor). Marcarlo actual pasa el anterior a terminado.
-- Devuelve id_ciclo NULL si no existe.
CREATE PROCEDURE `sp_guardar_semestre`(
    IN p_id INT,
    IN p_nombre VARCHAR(60),
    IN p_inicio DATE,
    IN p_fin DATE,
    IN p_estado VARCHAR(10)
)
BEGIN
    DECLARE v_id INT DEFAULT NULL;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;
    SELECT id INTO v_id FROM ciclos WHERE id = p_id FOR UPDATE;
    IF v_id IS NOT NULL THEN
        IF COALESCE(p_fin, (SELECT fecha_fin FROM ciclos WHERE id = v_id)) <= COALESCE(p_inicio, (SELECT fecha_inicio FROM ciclos WHERE id = v_id)) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La fecha de fin debe ser posterior a la de inicio';
        END IF;
        IF p_estado = 'actual' THEN
            UPDATE ciclos SET estado = 'terminado' WHERE estado = 'actual' AND id <> v_id;
        END IF;
        UPDATE ciclos
        SET nombre = COALESCE(p_nombre, nombre),
            fecha_inicio = COALESCE(p_inicio, fecha_inicio),
            fecha_fin = COALESCE(p_fin, fecha_fin),
            estado = COALESCE(p_estado, estado)
        WHERE id = v_id;
        CALL sp_sincronizar_inscripciones();
    END IF;
    COMMIT;
    SELECT v_id AS id_ciclo;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_captura_calificaciones`;
DELIMITER ;;
-- Tabla de captura de un grupo en un parcial: grupo, periodo, alumnos activos inscritos en ese grupo en el
-- semestre del parcial (inscripciones), materias activas
-- asignadas al grupo EN EL SEMESTRE del parcial y las calificaciones ya capturadas.
CREATE PROCEDURE `sp_captura_calificaciones`(IN p_id_grupo INT, IN p_id_periodo INT)
BEGIN
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS semestre
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id_periodo;

    SELECT a.id, a.nombre
    FROM alumnos a
    JOIN periodos p ON p.id = p_id_periodo
    JOIN inscripciones i ON i.id_alumno = a.id AND i.id_ciclo = p.id_ciclo AND i.id_grupo = p_id_grupo
    WHERE a.activo = TRUE
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    JOIN ciclo_materias cm ON cm.id_materia = m.id AND cm.id_grupo = p_id_grupo
    JOIN periodos p ON p.id = p_id_periodo AND p.id_ciclo = cm.id_ciclo
    WHERE m.activo = TRUE
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, k.calificacion
    FROM calificaciones k
    JOIN periodos p ON p.id = k.id_periodo
    JOIN alumnos a ON a.id = k.id_alumno AND a.activo = TRUE
    JOIN inscripciones i ON i.id_alumno = a.id AND i.id_ciclo = p.id_ciclo AND i.id_grupo = p_id_grupo
    WHERE k.id_periodo = p_id_periodo;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_guardar_calificaciones`;
DELIMITER ;;
-- Guarda un lote de un parcial en UNA transacción: todo o nada.
-- p_datos: [{"id_alumno":1,"id_materia":2,"calificacion":8.5}, ...]; calificacion null = borrarla.
-- Bloquea la fila del periodo (FOR UPDATE): dos guardados del mismo parcial no se mezclan y no se
-- puede cerrar el parcial a la mitad de un guardado. Registra en el historial cada valor que cambia.
CREATE PROCEDURE `sp_guardar_calificaciones`(
    IN p_id_periodo INT,
    IN p_registrado_por INT,
    IN p_datos JSON
)
BEGIN
    DECLARE v_abierto BOOLEAN;
    DECLARE v_id_ciclo INT;
    DECLARE v_filas INT;
    DECLARE v_distintas INT;
    DECLARE v_cambios INT;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        DROP TEMPORARY TABLE IF EXISTS tmp_calificaciones;
        RESIGNAL;
    END;

    DROP TEMPORARY TABLE IF EXISTS tmp_calificaciones;
    CREATE TEMPORARY TABLE tmp_calificaciones (
        id_alumno INT NOT NULL,
        id_materia INT NOT NULL,
        calificacion DECIMAL(5,2) NULL,
        anterior DECIMAL(3,1) NULL
    );

    START TRANSACTION;

    SELECT abierto, id_ciclo INTO v_abierto, v_id_ciclo FROM periodos WHERE id = p_id_periodo FOR UPDATE;
    IF v_abierto IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Periodo no encontrado';
    END IF;
    IF NOT v_abierto THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El periodo está cerrado';
    END IF;

    INSERT INTO tmp_calificaciones (id_alumno, id_materia, calificacion)
    SELECT j.id_alumno, j.id_materia, j.calificacion
    FROM JSON_TABLE(p_datos, '$[*]' COLUMNS (
        id_alumno INT PATH '$.id_alumno' ERROR ON EMPTY ERROR ON ERROR,
        id_materia INT PATH '$.id_materia' ERROR ON EMPTY ERROR ON ERROR,
        calificacion DECIMAL(5,2) PATH '$.calificacion' ERROR ON EMPTY ERROR ON ERROR
    )) AS j;

    SELECT COUNT(*), COUNT(DISTINCT id_alumno, id_materia) INTO v_filas, v_distintas FROM tmp_calificaciones;
    IF v_filas = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No hay calificaciones que guardar';
    END IF;
    IF v_filas <> v_distintas THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay calificaciones repetidas en la captura';
    END IF;
    IF EXISTS (SELECT 1 FROM tmp_calificaciones
               WHERE calificacion IS NOT NULL
                 AND (calificacion < 0 OR calificacion > 10 OR calificacion <> ROUND(calificacion, 1))) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Las calificaciones van de 0 a 10 con un decimal como máximo';
    END IF;
    IF EXISTS (SELECT 1 FROM tmp_calificaciones t LEFT JOIN alumnos a ON a.id = t.id_alumno
               WHERE a.id IS NULL OR a.activo = FALSE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay alumnos inexistentes o dados de baja en la captura';
    END IF;
    IF EXISTS (SELECT 1 FROM tmp_calificaciones t
               LEFT JOIN inscripciones i ON i.id_alumno = t.id_alumno AND i.id_ciclo = v_id_ciclo
               WHERE i.id_alumno IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay alumnos que no están inscritos en un grupo en este semestre; recarga la captura';
    END IF;
    IF EXISTS (SELECT 1 FROM tmp_calificaciones t
               LEFT JOIN inscripciones i ON i.id_alumno = t.id_alumno AND i.id_ciclo = v_id_ciclo
               WHERE NOT EXISTS (SELECT 1 FROM ciclo_materias cm JOIN materias m ON m.id = cm.id_materia
                                 WHERE cm.id_ciclo = v_id_ciclo AND cm.id_materia = t.id_materia
                                   AND cm.id_grupo = i.id_grupo AND m.activo = TRUE)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay materias que no corresponden al grupo del alumno en este semestre';
    END IF;

    UPDATE tmp_calificaciones t
    LEFT JOIN calificaciones k ON k.id_alumno = t.id_alumno AND k.id_materia = t.id_materia AND k.id_periodo = p_id_periodo
    SET t.anterior = k.calificacion;

    INSERT INTO calificaciones_historial (id_alumno, id_materia, id_periodo, valor_anterior, valor_nuevo, cambiado_por)
    SELECT id_alumno, id_materia, p_id_periodo, anterior, calificacion, p_registrado_por
    FROM tmp_calificaciones
    WHERE NOT (anterior <=> calificacion);
    SET v_cambios = ROW_COUNT();

    INSERT INTO calificaciones (id_alumno, id_materia, id_periodo, calificacion, registrado_por)
    SELECT id_alumno, id_materia, p_id_periodo, calificacion, p_registrado_por
    FROM tmp_calificaciones
    WHERE calificacion IS NOT NULL AND NOT (anterior <=> calificacion)
    ON DUPLICATE KEY UPDATE calificacion = VALUES(calificacion), registrado_por = VALUES(registrado_por);

    DELETE k FROM calificaciones k
    JOIN tmp_calificaciones t ON t.id_alumno = k.id_alumno AND t.id_materia = k.id_materia
    WHERE k.id_periodo = p_id_periodo AND t.calificacion IS NULL;

    COMMIT;
    DROP TEMPORARY TABLE tmp_calificaciones;

    SELECT v_cambios AS cambios;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_boleta_calificaciones`;
DELIMITER ;;
-- Boleta de un alumno en un semestre: alumno, semestre y por materia P1, P2 y P3 (la suma y el estado
-- los calcula el backend). Materias: las activas asignadas a su grupo en ese semestre y cualquiera en la
-- que ya tenga calificaciones. Sin filas en el primero = no existe el alumno; en el segundo, el semestre.
CREATE PROCEDURE `sp_boleta_calificaciones`(IN p_id_alumno INT, IN p_id_ciclo INT)
BEGIN
    DECLARE v_id_grupo INT DEFAULT NULL;
    -- El grupo de ESE semestre (inscripciones); sin inscripción, solo las materias con calificaciones.
    SELECT id_grupo INTO v_id_grupo FROM inscripciones WHERE id_alumno = p_id_alumno AND id_ciclo = p_id_ciclo;

    -- grado: el grupo de ESE semestre; NULL si no estuvo inscrito (nunca el de hoy).
    SELECT a.id, a.nombre, g.nombre AS grado, a.activo, a.foto_url
    FROM alumnos a LEFT JOIN grupos g ON g.id = v_id_grupo
    WHERE a.id = p_id_alumno;
    SELECT id, nombre, estado FROM ciclos WHERE id = p_id_ciclo;

    SELECT m.id, m.nombre,
           MAX(IF(p.numero = 1, k.calificacion, NULL)) AS p1,
           MAX(IF(p.numero = 2, k.calificacion, NULL)) AS p2,
           MAX(IF(p.numero = 3, k.calificacion, NULL)) AS p3
    FROM materias m
    LEFT JOIN periodos p ON p.id_ciclo = p_id_ciclo
    LEFT JOIN calificaciones k ON k.id_materia = m.id AND k.id_periodo = p.id AND k.id_alumno = p_id_alumno
    GROUP BY m.id, m.nombre
    HAVING COUNT(k.id) > 0
        OR MAX(m.activo) = TRUE AND EXISTS (SELECT 1 FROM ciclo_materias cm
                                            WHERE cm.id_ciclo = p_id_ciclo AND cm.id_materia = m.id AND cm.id_grupo = v_id_grupo)
    ORDER BY m.nombre;
END ;;
DELIMITER ;
DROP PROCEDURE IF EXISTS `sp_reporte_calificaciones`;
DELIMITER ;;
-- Reporte de un grupo en un semestre: semestre, grupo, alumnos inscritos en ese grupo en ESE semestre
-- (activos, y dados de baja con calificaciones en el semestre; incluye a los que ya se promovieron), materias (activas asignadas al grupo en el semestre o con calificaciones
-- de esos alumnos) y cada calificación con su número de parcial.
CREATE PROCEDURE `sp_reporte_calificaciones`(IN p_id_grupo INT, IN p_id_ciclo INT)
BEGIN
    SELECT id, nombre, estado FROM ciclos WHERE id = p_id_ciclo;
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT a.id, a.nombre, a.grado, a.activo, a.foto_url
    FROM alumnos a
    JOIN inscripciones i ON i.id_alumno = a.id AND i.id_ciclo = p_id_ciclo AND i.id_grupo = p_id_grupo
    WHERE (a.activo = TRUE OR EXISTS (SELECT 1 FROM calificaciones k
                                      JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                                      WHERE k.id_alumno = a.id))
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    WHERE (m.activo = TRUE AND EXISTS (SELECT 1 FROM ciclo_materias cm
                                       WHERE cm.id_ciclo = p_id_ciclo AND cm.id_materia = m.id AND cm.id_grupo = p_id_grupo))
       OR EXISTS (SELECT 1 FROM calificaciones k
                  JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                  JOIN inscripciones i ON i.id_alumno = k.id_alumno AND i.id_ciclo = p_id_ciclo AND i.id_grupo = p_id_grupo
                  WHERE k.id_materia = m.id)
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, p.numero, k.calificacion
    FROM calificaciones k
    JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
    JOIN inscripciones i ON i.id_alumno = k.id_alumno AND i.id_ciclo = p_id_ciclo AND i.id_grupo = p_id_grupo;
END ;;
DELIMITER ;

-- 1. Semestres con calificaciones: el grupo en el que se le calificó. (ON DUPLICATE KEY sin cambios en lugar de
--    INSERT IGNORE: así cualquier otro error sí detiene la migración.)
INSERT INTO inscripciones (id_alumno, id_ciclo, id_grupo)
SELECT x.id_alumno, x.id_ciclo, x.id_grupo FROM (
    SELECT d.id_alumno, d.id_ciclo,
           COALESCE((SELECT cm.id_grupo
                     FROM calificaciones k
                     JOIN periodos p ON p.id = k.id_periodo
                     JOIN ciclo_materias cm ON cm.id_ciclo = p.id_ciclo AND cm.id_materia = k.id_materia
                     WHERE k.id_alumno = d.id_alumno AND p.id_ciclo = d.id_ciclo
                     GROUP BY cm.id_grupo
                     ORDER BY COUNT(*) DESC, (cm.id_grupo = a.id_grupo) DESC, cm.id_grupo
                     LIMIT 1), a.id_grupo) AS id_grupo
    FROM (SELECT DISTINCT k.id_alumno, p.id_ciclo FROM calificaciones k JOIN periodos p ON p.id = k.id_periodo) AS d
    JOIN alumnos a ON a.id = d.id_alumno
) AS x
WHERE x.id_grupo IS NOT NULL
ON DUPLICATE KEY UPDATE id_grupo = inscripciones.id_grupo;

-- 2. Activos en el semestre actual y los próximos, con su grupo de hoy.
CALL sp_sincronizar_inscripciones();

-- 3. Revisión (la muestra actualizar.sh): alumnos con calificaciones en un semestre y sin grupo registrado en él
--    (no tenían grupo al migrar). No salen en la captura ni en el reporte de un grupo en ese semestre: revísalos.
SELECT COUNT(*) AS inscripciones_pendientes_de_revisar
FROM (SELECT DISTINCT k.id_alumno, p.id_ciclo FROM calificaciones k JOIN periodos p ON p.id = k.id_periodo) AS d
LEFT JOIN inscripciones i ON i.id_alumno = d.id_alumno AND i.id_ciclo = d.id_ciclo
WHERE i.id_alumno IS NULL;
