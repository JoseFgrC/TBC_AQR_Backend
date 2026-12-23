-- =====================================================================
--  2026-12-22 · Grupos como catálogo propio
--  - Tabla grupos: un grupo por grado (1 a 6; nombre "1°" generado; activo). UNIQUE (grado). Sin letra.
--  - alumnos.id_grupo y materia_grupos.id_grupo con FK a grupos (no se puede borrar un grupo en uso).
--  - Datos: crea los grupos a partir de alumnos.grado y materia_grupos.grado normalizando variantes
--    ("1", "1°", "1ro", "1er A", "1A" -> 1°; "3ro" -> 3°; la letra, si la hay, se ignora). Los textos
--    que no se pueden interpretar quedan con id_grupo NULL en alumnos (se ven como "Sin grupo") y se
--    listan en grupos_migracion_pendientes. No se borra ni se cambia ningún alumno, asistencia ni
--    calificación.
--  - Si la BD ya tenía la primera versión de esta migración (grupos con letra), los grupos del mismo
--    grado se juntan en uno (el de menor id) y se quita la columna letra.
--  - alumnos.grado y materia_grupos.grado se CONSERVAN como copia del nombre del grupo (los SPs los
--    llenan). Se quitarán en una migración posterior.
--  - Procedimientos de alumnos, materias, calificaciones y reportes usan id_grupo; sp_*_grupo nuevos.
--  Se puede correr más de una vez. Igual a lo que trae database/schema.sql. La aplica
--  deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-22_grupos.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS `grupos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `grado` tinyint NOT NULL,
  `nombre` varchar(20) GENERATED ALWAYS AS (concat(`grado`,_utf8mb4'°')) STORED,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_grupos_grado` (`grado`),
  CONSTRAINT `chk_grupos_grado` CHECK ((`grado` between 1 and 6))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Textos de grupo que la migración no pudo interpretar (para revisarlos a mano en Grupos).
CREATE TABLE IF NOT EXISTS `grupos_migracion_pendientes` (
  `origen` varchar(20) NOT NULL,
  `valor` varchar(20) NOT NULL,
  `registros` int NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`origen`,`valor`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------- Ayudantes temporales (se borran al final) ----------
DROP PROCEDURE IF EXISTS `aqr_tmp_ddl`;
DELIMITER ;;
-- Ejecuta p_sql solo si p_falta es verdadero (condición sobre information_schema).
CREATE PROCEDURE `aqr_tmp_ddl`(IN p_falta BOOLEAN, IN p_sql TEXT)
BEGIN
    IF p_falta THEN
        SET @aqr_sql = p_sql;
        PREPARE aqr_stmt FROM @aqr_sql;
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
    END IF;
END ;;
DELIMITER ;

DROP FUNCTION IF EXISTS `aqr_tmp_grupo_norm`;
DELIMITER ;;
-- Texto de grupo -> su grado ("1".."6") o NULL. " 1° a" -> "1", "3ro" -> "3", "2do B" -> "2",
-- "1er A" -> "1", "1era" -> "1", "1.ºC" -> "1". El ordinal se quita antes que los espacios y solo si
-- termina ahí; la letra final, si la hay, se ignora.
CREATE FUNCTION `aqr_tmp_grupo_norm`(p_texto VARCHAR(20)) RETURNS VARCHAR(1) DETERMINISTIC
BEGIN
    DECLARE v VARCHAR(40);
    SET v = UPPER(REGEXP_REPLACE(COALESCE(p_texto, ''), '[°º.\\-_]', ''));
    SET v = REGEXP_REPLACE(v, '^[[:space:]]*([0-9]+)[[:space:]]*(ERO|ERA|RO|RA|DO|DA|ER|TO|TA|VO|VA|NO|NA|MO|MA)([[:space:]]|$)', '$1 ');
    SET v = REGEXP_REPLACE(v, '[[:space:]]', '');
    RETURN IF(REGEXP_LIKE(v, '^[1-6][A-Z]?$', 'c'), LEFT(v, 1), NULL);
END ;;
DELIMITER ;

-- ---------- Columnas y llaves ----------
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'alumnos' AND COLUMN_NAME = 'id_grupo'),
    'ALTER TABLE alumnos ADD COLUMN id_grupo int DEFAULT NULL AFTER nombre');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'alumnos' AND CONSTRAINT_NAME = 'fk_alumnos_grupo'),
    'ALTER TABLE alumnos ADD CONSTRAINT fk_alumnos_grupo FOREIGN KEY (id_grupo) REFERENCES grupos (id)');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos' AND COLUMN_NAME = 'id_grupo'),
    'ALTER TABLE materia_grupos ADD COLUMN id_grupo int DEFAULT NULL AFTER id_materia');

-- ---------- Primera versión con letra: juntar los grupos del mismo grado y quitar la letra ----------
SET @aqr_con_letra = EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'grupos' AND COLUMN_NAME = 'letra');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'UPDATE alumnos a JOIN grupos g ON g.id = a.id_grupo JOIN (SELECT grado, MIN(id) AS id FROM grupos GROUP BY grado) k ON k.grado = g.grado SET a.id_grupo = k.id WHERE a.id_grupo <> k.id');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'UPDATE IGNORE materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo JOIN (SELECT grado, MIN(id) AS id FROM grupos GROUP BY grado) k ON k.grado = g.grado SET mg.id_grupo = k.id WHERE mg.id_grupo <> k.id');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'DELETE mg FROM materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo JOIN (SELECT grado, MIN(id) AS id FROM grupos GROUP BY grado) k ON k.grado = g.grado WHERE mg.id_grupo <> k.id');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'UPDATE grupos g JOIN (SELECT grado, MIN(id) AS id, MAX(activo) AS activo FROM grupos GROUP BY grado) k ON k.id = g.id SET g.activo = k.activo');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'DELETE g FROM grupos g JOIN (SELECT grado, MIN(id) AS id FROM grupos GROUP BY grado) k ON k.grado = g.grado WHERE g.id <> k.id');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'ALTER TABLE grupos DROP CHECK chk_grupos_letra, DROP INDEX uq_grupos_grado_letra, DROP COLUMN nombre, DROP COLUMN letra');
CALL aqr_tmp_ddl(@aqr_con_letra,
    'ALTER TABLE grupos ADD COLUMN nombre varchar(20) GENERATED ALWAYS AS (concat(grado, _utf8mb4''°'')) STORED AFTER grado, ADD UNIQUE KEY uq_grupos_grado (grado)');

-- ---------- Datos: grupos a partir de los textos actuales ----------
INSERT IGNORE INTO grupos (grado)
SELECT DISTINCT CAST(n AS UNSIGNED)
FROM (SELECT aqr_tmp_grupo_norm(grado) AS n FROM alumnos
      UNION SELECT aqr_tmp_grupo_norm(grado) FROM materia_grupos) AS t
WHERE n IS NOT NULL;

UPDATE alumnos a
JOIN grupos g ON g.grado = CAST(aqr_tmp_grupo_norm(a.grado) AS UNSIGNED)
SET a.id_grupo = g.id, a.grado = g.nombre
WHERE a.id_grupo IS NULL AND aqr_tmp_grupo_norm(a.grado) IS NOT NULL;
-- Copia del nombre al día (también tras quitar la letra: "1°A" -> "1°").
UPDATE alumnos a JOIN grupos g ON g.id = a.id_grupo SET a.grado = g.nombre WHERE NOT (a.grado <=> g.nombre);

UPDATE materia_grupos mg
JOIN grupos g ON g.grado = CAST(aqr_tmp_grupo_norm(mg.grado) AS UNSIGNED)
SET mg.id_grupo = g.id
WHERE mg.id_grupo IS NULL AND aqr_tmp_grupo_norm(mg.grado) IS NOT NULL;

INSERT IGNORE INTO grupos_migracion_pendientes (origen, valor, registros)
SELECT 'alumnos', COALESCE(grado, ''), COUNT(*) FROM alumnos
WHERE id_grupo IS NULL AND grado IS NOT NULL AND TRIM(grado) <> '' GROUP BY grado;
INSERT IGNORE INTO grupos_migracion_pendientes (origen, valor, registros)
SELECT 'materia_grupos', grado, COUNT(*) FROM materia_grupos WHERE id_grupo IS NULL GROUP BY grado;

-- La misma materia en "1A" y "1°B" (ahora ambos 1°): queda una sola asignación. Las que no se
-- pudieron interpretar se quitan (solo es la asignación materia-grupo; quedan anotadas arriba).
DELETE mg FROM materia_grupos mg
JOIN materia_grupos otra ON otra.id_materia = mg.id_materia AND otra.id_grupo = mg.id_grupo AND otra.grado < mg.grado;
DELETE FROM materia_grupos WHERE id_grupo IS NULL;
UPDATE materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo SET mg.grado = g.nombre WHERE mg.grado <> g.nombre;

CALL aqr_tmp_ddl((SELECT IS_NULLABLE = 'YES' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos' AND COLUMN_NAME = 'id_grupo'),
    'ALTER TABLE materia_grupos MODIFY id_grupo int NOT NULL');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos' AND CONSTRAINT_NAME = 'fk_materia_grupos_grupo'),
    'ALTER TABLE materia_grupos ADD CONSTRAINT fk_materia_grupos_grupo FOREIGN KEY (id_grupo) REFERENCES grupos (id)');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos' AND INDEX_NAME = 'uq_materia_grupos_grupo'),
    'ALTER TABLE materia_grupos ADD UNIQUE KEY uq_materia_grupos_grupo (id_materia, id_grupo)');

DROP PROCEDURE IF EXISTS `aqr_tmp_ddl`;
DROP FUNCTION IF EXISTS `aqr_tmp_grupo_norm`;

-- ---------- Procedimientos ----------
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
    IF p_id_grupo IS NOT NULL THEN
        SELECT nombre INTO v_grupo FROM grupos WHERE id = p_id_grupo AND activo = TRUE;
        IF v_grupo IS NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El grupo no existe o está desactivado';
        END IF;
    END IF;

    -- grado: copia del nombre del grupo (compatibilidad; se quitará en una migración posterior).
    INSERT INTO alumnos (nombre, id_grupo, grado, foto_url, qr_token)
    VALUES (p_nombre, p_id_grupo, v_grupo, p_foto_url, p_qr_token);

    SELECT LAST_INSERT_ID() AS id_alumno;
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
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_obtener_alumno`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_alumno`(IN p_id INT)
BEGIN
    SELECT a.*, g.activo AS grupo_activo FROM alumnos a LEFT JOIN grupos g ON g.id = a.id_grupo WHERE a.id = p_id;

    SELECT p.id, p.nombre, p.telefono, t.parentesco,
           p.telegram_vinculado, p.notificaciones_activas
    FROM alumno_tutores t
    JOIN padres p ON p.id = t.id_padre
    WHERE t.id_alumno = p_id
    ORDER BY p.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_alumnos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_alumnos`()
BEGIN
    SELECT a.id, a.nombre, a.id_grupo, a.grado, a.foto_url, a.activo, a.baja_en,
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
    SELECT asi.id, asi.id_alumno, a.nombre AS alumno, a.id_grupo, a.grado, a.activo, asi.tipo, asi.estado,
           TIME_FORMAT(asi.hora_programada, '%H:%i') AS hora_programada, asi.fecha_hora
    FROM asistencias asi
    JOIN alumnos a ON a.id = asi.id_alumno
    WHERE (p_id_alumno IS NULL OR asi.id_alumno = p_id_alumno)
      AND DATE(asi.fecha_hora) BETWEEN p_fecha_inicio AND p_fecha_fin
    ORDER BY asi.fecha_hora DESC;
END ;;
DELIMITER ;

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
    SELECT a.id, a.nombre, a.id_grupo, a.grado, a.activo, DATE_FORMAT(a.baja_en, '%Y-%m-%d') AS baja_en,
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
    ORDER BY (a.id_grupo IS NULL), (SELECT g.grado FROM grupos g WHERE g.id = a.id_grupo), a.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_materias`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_materias`()
BEGIN
    SELECT id, nombre, activo FROM materias ORDER BY nombre;
    SELECT mg.id_materia, mg.id_grupo, g.nombre AS grado
    FROM materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo
    ORDER BY g.grado;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_guardar_materia`;
DELIMITER ;;
CREATE PROCEDURE `sp_guardar_materia`(
    IN p_id INT,
    IN p_nombre VARCHAR(100),
    IN p_activo BOOLEAN,
    IN p_grupos JSON
)
BEGIN
    DECLARE v_id INT DEFAULT p_id;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    IF v_id IS NULL THEN
        INSERT INTO materias (nombre) VALUES (p_nombre);
        SET v_id = LAST_INSERT_ID();
    ELSEIF NOT EXISTS (SELECT 1 FROM materias WHERE id = v_id FOR UPDATE) THEN
        SET v_id = NULL;
    ELSE
        UPDATE materias
        SET nombre = COALESCE(p_nombre, nombre),
            activo = COALESCE(p_activo, activo)
        WHERE id = v_id;
    END IF;

    IF v_id IS NOT NULL AND p_grupos IS NOT NULL THEN
        -- p_grupos: [id_grupo, ...] de grupos activos (o que la materia ya tenía, aunque se hayan
        -- desactivado); uno que no exista o un desactivado nuevo cancela todo.
        IF EXISTS (SELECT 1 FROM JSON_TABLE(p_grupos, '$[*]' COLUMNS (id_grupo INT PATH '$' ERROR ON ERROR)) AS j
                   LEFT JOIN grupos g ON g.id = j.id_grupo
                     AND (g.activo = TRUE OR EXISTS (SELECT 1 FROM materia_grupos mg WHERE mg.id_materia = v_id AND mg.id_grupo = g.id))
                   WHERE g.id IS NULL) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Un grupo elegido no existe o está desactivado';
        END IF;
        DELETE FROM materia_grupos WHERE id_materia = v_id;
        INSERT IGNORE INTO materia_grupos (id_materia, id_grupo, grado)
        SELECT v_id, g.id, g.nombre
        FROM JSON_TABLE(p_grupos, '$[*]' COLUMNS (id_grupo INT PATH '$' ERROR ON ERROR)) AS j
        JOIN grupos g ON g.id = j.id_grupo;
    END IF;

    COMMIT;
    SELECT v_id AS id_materia;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_captura_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_captura_calificaciones`(IN p_id_grupo INT, IN p_id_periodo INT)
BEGIN
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS ciclo
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id_periodo;

    SELECT a.id, a.nombre
    FROM alumnos a
    WHERE a.activo = TRUE AND a.id_grupo = p_id_grupo
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    JOIN materia_grupos g ON g.id_materia = m.id AND g.id_grupo = p_id_grupo
    WHERE m.activo = TRUE
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, k.calificacion
    FROM calificaciones k
    JOIN alumnos a ON a.id = k.id_alumno AND a.activo = TRUE AND a.id_grupo = p_id_grupo
    WHERE k.id_periodo = p_id_periodo;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_guardar_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_guardar_calificaciones`(
    IN p_id_periodo INT,
    IN p_registrado_por INT,
    IN p_datos JSON
)
BEGIN
    DECLARE v_abierto BOOLEAN;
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

    SELECT abierto INTO v_abierto FROM periodos WHERE id = p_id_periodo FOR UPDATE;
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
               JOIN alumnos a ON a.id = t.id_alumno
               WHERE NOT EXISTS (SELECT 1 FROM materia_grupos g JOIN materias m ON m.id = g.id_materia
                                 WHERE g.id_materia = t.id_materia AND g.id_grupo = a.id_grupo AND m.activo = TRUE)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay materias que no corresponden al grupo del alumno';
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
CREATE PROCEDURE `sp_boleta_calificaciones`(IN p_id_alumno INT, IN p_id_ciclo INT)
BEGIN
    DECLARE v_id_grupo INT;
    SELECT id_grupo INTO v_id_grupo FROM alumnos WHERE id = p_id_alumno;

    SELECT id, nombre, grado, activo FROM alumnos WHERE id = p_id_alumno;
    SELECT id, nombre FROM ciclos WHERE id = p_id_ciclo;

    SELECT m.id, m.nombre,
           MAX(IF(p.numero = 1, k.calificacion, NULL)) AS p1,
           MAX(IF(p.numero = 2, k.calificacion, NULL)) AS p2,
           MAX(IF(p.numero = 3, k.calificacion, NULL)) AS p3
    FROM materias m
    LEFT JOIN periodos p ON p.id_ciclo = p_id_ciclo
    LEFT JOIN calificaciones k ON k.id_materia = m.id AND k.id_periodo = p.id AND k.id_alumno = p_id_alumno
    GROUP BY m.id, m.nombre
    HAVING COUNT(k.id) > 0
        OR MAX(m.activo) = TRUE AND EXISTS (SELECT 1 FROM materia_grupos g WHERE g.id_materia = m.id AND g.id_grupo = v_id_grupo)
    ORDER BY m.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_reporte_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_reporte_calificaciones`(IN p_id_grupo INT, IN p_id_ciclo INT)
BEGIN
    SELECT id, nombre FROM ciclos WHERE id = p_id_ciclo;
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT a.id, a.nombre, a.grado, a.activo
    FROM alumnos a
    WHERE a.id_grupo = p_id_grupo
      AND (a.activo = TRUE OR EXISTS (SELECT 1 FROM calificaciones k
                                      JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                                      WHERE k.id_alumno = a.id))
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    WHERE (m.activo = TRUE AND EXISTS (SELECT 1 FROM materia_grupos g WHERE g.id_materia = m.id AND g.id_grupo = p_id_grupo))
       OR EXISTS (SELECT 1 FROM calificaciones k
                  JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                  JOIN alumnos a ON a.id = k.id_alumno AND a.id_grupo = p_id_grupo
                  WHERE k.id_materia = m.id)
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, p.numero, k.calificacion
    FROM calificaciones k
    JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
    JOIN alumnos a ON a.id = k.id_alumno AND a.id_grupo = p_id_grupo;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_grupos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_grupos`()
BEGIN
    SELECT g.id, g.grado, g.nombre, g.activo, g.creado_en,
           (SELECT COUNT(*) FROM alumnos a WHERE a.id_grupo = g.id AND a.activo = TRUE) AS total_alumnos,
           (SELECT GROUP_CONCAT(m.nombre ORDER BY m.nombre SEPARATOR ', ')
              FROM materia_grupos mg JOIN materias m ON m.id = mg.id_materia
             WHERE mg.id_grupo = g.id AND m.activo = TRUE) AS materias
    FROM grupos g
    ORDER BY g.grado;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_crear_grupo`;
DELIMITER ;;
CREATE PROCEDURE `sp_crear_grupo`(IN p_grado TINYINT)
BEGIN
    IF EXISTS (SELECT 1 FROM grupos WHERE grado = p_grado) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ya existe un grupo de ese grado';
    END IF;
    INSERT INTO grupos (grado) VALUES (p_grado);
    SELECT LAST_INSERT_ID() AS id_grupo;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_actualizar_grupo`;
DELIMITER ;;
CREATE PROCEDURE `sp_actualizar_grupo`(IN p_id INT, IN p_grado TINYINT)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;
    IF NOT EXISTS (SELECT 1 FROM grupos WHERE id = p_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Grupo no encontrado';
    END IF;
    IF EXISTS (SELECT 1 FROM grupos WHERE grado = p_grado AND id <> p_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ya existe un grupo de ese grado';
    END IF;
    START TRANSACTION;
    UPDATE grupos SET grado = p_grado WHERE id = p_id;
    -- Copias del nombre (compatibilidad): siguen al grupo.
    UPDATE alumnos a JOIN grupos g ON g.id = a.id_grupo SET a.grado = g.nombre WHERE g.id = p_id;
    UPDATE materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo SET mg.grado = g.nombre WHERE g.id = p_id;
    COMMIT;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_cambiar_estado_grupo`;
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_estado_grupo`(IN p_id INT, IN p_activo BOOLEAN)
BEGIN
    UPDATE grupos SET activo = p_activo WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_obtener_grupo`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_grupo`(IN p_id INT)
BEGIN
    SELECT id, grado, nombre, activo, creado_en, actualizado_en FROM grupos WHERE id = p_id;
    SELECT a.id, a.nombre, a.foto_url, a.activo
    FROM alumnos a WHERE a.id_grupo = p_id
    ORDER BY a.activo DESC, a.nombre;
    SELECT m.id, m.nombre, m.activo
    FROM materia_grupos mg JOIN materias m ON m.id = mg.id_materia
    WHERE mg.id_grupo = p_id
    ORDER BY m.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_mover_alumnos`;
DELIMITER ;;
CREATE PROCEDURE `sp_mover_alumnos`(IN p_alumnos JSON, IN p_id_grupo INT)
BEGIN
    DECLARE v_grupo VARCHAR(20) DEFAULT NULL;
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
    SELECT ROW_COUNT() AS movidos;
    COMMIT;
END ;;
DELIMITER ;

