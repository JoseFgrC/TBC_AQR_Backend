-- =====================================================================
--  2026-12-20 · Calificaciones y corrección del reporte de asistencia
--  - Tablas ciclos, periodos, materias, materia_grupos, calificaciones y calificaciones_historial.
--  - Procedimientos de Calificaciones (sp_*_materia(s), sp_*_ciclo(s), sp_cambiar_estado_periodo,
--    sp_captura/guardar/boleta/reporte/historial_calificaciones).
--  - sp_reporte_asistencia: group_concat_max_len = 8192 (fechas_falta se cortaba en la fecha 86).
--  Se puede correr más de una vez: CREATE TABLE IF NOT EXISTS y DROP PROCEDURE IF EXISTS.
--  Igual a lo que trae database/schema.sql. La aplica deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-20_calificaciones.sql
-- =====================================================================

-- ---------- Calificaciones ----------
-- Un ciclo (p. ej. "Semestre 2026-B") tiene 3 parciales. Cada parcial vale de 0 a 10 con un decimal;
-- una materia se aprueba si la suma de sus 3 parciales es de 24 o más. Las materias se asignan a
-- grupos (el texto de alumnos.grado). Sin ON DELETE CASCADE: un alumno con calificaciones no se
-- borra (se desactiva con alumnos.activo).
CREATE TABLE IF NOT EXISTS `ciclos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(60) NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ciclos_nombre` (`nombre`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `periodos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_ciclo` int NOT NULL,
  `numero` tinyint NOT NULL,
  `nombre` varchar(30) NOT NULL,
  `abierto` tinyint(1) NOT NULL DEFAULT '1',
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_periodos_ciclo_numero` (`id_ciclo`,`numero`),
  CONSTRAINT `fk_periodos_ciclo` FOREIGN KEY (`id_ciclo`) REFERENCES `ciclos` (`id`),
  CONSTRAINT `chk_periodos_numero` CHECK ((`numero` between 1 and 3))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `materias` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(100) NOT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_materias_nombre` (`nombre`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `materia_grupos` (
  `id_materia` int NOT NULL,
  `grado` varchar(20) NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_materia`,`grado`),
  KEY `idx_materia_grupos_grado` (`grado`),
  CONSTRAINT `fk_materia_grupos_materia` FOREIGN KEY (`id_materia`) REFERENCES `materias` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE IF NOT EXISTS `calificaciones` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_alumno` int NOT NULL,
  `id_materia` int NOT NULL,
  `id_periodo` int NOT NULL,
  `calificacion` decimal(3,1) NOT NULL,
  `registrado_por` int DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_calificaciones` (`id_alumno`,`id_materia`,`id_periodo`),
  KEY `idx_calificaciones_periodo` (`id_periodo`,`id_materia`),
  KEY `idx_calificaciones_materia` (`id_materia`),
  KEY `idx_calificaciones_registrado_por` (`registrado_por`),
  CONSTRAINT `fk_calificaciones_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`),
  CONSTRAINT `fk_calificaciones_materia` FOREIGN KEY (`id_materia`) REFERENCES `materias` (`id`),
  CONSTRAINT `fk_calificaciones_periodo` FOREIGN KEY (`id_periodo`) REFERENCES `periodos` (`id`),
  CONSTRAINT `fk_calificaciones_admin` FOREIGN KEY (`registrado_por`) REFERENCES `admins` (`id`),
  CONSTRAINT `chk_calificaciones_rango` CHECK ((`calificacion` between 0 and 10))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Cada cambio de una calificación: valor_anterior NULL = se capturó; valor_nuevo NULL = se borró.
CREATE TABLE IF NOT EXISTS `calificaciones_historial` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_alumno` int NOT NULL,
  `id_materia` int NOT NULL,
  `id_periodo` int NOT NULL,
  `valor_anterior` decimal(3,1) DEFAULT NULL,
  `valor_nuevo` decimal(3,1) DEFAULT NULL,
  `cambiado_por` int DEFAULT NULL,
  `cambiado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_calificaciones_historial_alumno` (`id_alumno`,`cambiado_en`),
  KEY `idx_calificaciones_historial_materia` (`id_materia`),
  KEY `idx_calificaciones_historial_periodo` (`id_periodo`),
  KEY `idx_calificaciones_historial_admin` (`cambiado_por`),
  CONSTRAINT `fk_calificaciones_historial_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`),
  CONSTRAINT `fk_calificaciones_historial_materia` FOREIGN KEY (`id_materia`) REFERENCES `materias` (`id`),
  CONSTRAINT `fk_calificaciones_historial_periodo` FOREIGN KEY (`id_periodo`) REFERENCES `periodos` (`id`),
  CONSTRAINT `fk_calificaciones_historial_admin` FOREIGN KEY (`cambiado_por`) REFERENCES `admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
    SELECT a.id, a.nombre, a.grado,
           COUNT(c.fecha) AS dias_clase,
           COUNT(e.id) AS asistencias,
           CAST(COALESCE(SUM(e.estado = 'puntual'), 0) AS UNSIGNED) AS puntuales,
           CAST(COALESCE(SUM(e.estado = 'retardo'), 0) AS UNSIGNED) AS retardos,
           COUNT(c.fecha) - COUNT(e.id) AS faltas,
           CAST(COALESCE(SUM(s.estado = 'anticipada'), 0) AS UNSIGNED) AS salidas_anticipadas,
           GROUP_CONCAT(IF(c.fecha IS NOT NULL AND e.id IS NULL, DATE_FORMAT(c.fecha, '%Y-%m-%d'), NULL) ORDER BY c.fecha SEPARATOR ', ') AS fechas_falta
    FROM alumnos a
    LEFT JOIN clases c ON c.fecha >= DATE(a.creado_en)
    LEFT JOIN asistencias e ON e.id_alumno = a.id AND e.tipo = 'entrada'
         AND e.fecha_hora >= c.fecha AND e.fecha_hora < c.fecha + INTERVAL 1 DAY
    LEFT JOIN asistencias s ON s.id_alumno = a.id AND s.tipo = 'salida'
         AND s.fecha_hora >= c.fecha AND s.fecha_hora < c.fecha + INTERVAL 1 DAY
    WHERE a.activo = TRUE AND (p_id_alumno IS NULL OR a.id = p_id_alumno)
    GROUP BY a.id
    ORDER BY a.grado, a.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_materias`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_materias`()
BEGIN
    SELECT id, nombre, activo FROM materias ORDER BY nombre;
    SELECT id_materia, grado FROM materia_grupos ORDER BY grado;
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
        DELETE FROM materia_grupos WHERE id_materia = v_id;
        INSERT IGNORE INTO materia_grupos (id_materia, grado)
        SELECT v_id, TRIM(j.grado)
        FROM JSON_TABLE(p_grupos, '$[*]' COLUMNS (grado VARCHAR(20) PATH '$' ERROR ON ERROR)) AS j
        WHERE TRIM(j.grado) <> '';
    END IF;

    COMMIT;
    SELECT v_id AS id_materia;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_ciclos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_ciclos`()
BEGIN
    SELECT id, nombre, creado_en FROM ciclos ORDER BY creado_en DESC, id DESC;
    SELECT id, id_ciclo, numero, nombre, abierto FROM periodos ORDER BY id_ciclo, numero;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_crear_ciclo`;
DELIMITER ;;
CREATE PROCEDURE `sp_crear_ciclo`(IN p_nombre VARCHAR(60))
BEGIN
    DECLARE v_id INT;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;
    INSERT INTO ciclos (nombre) VALUES (p_nombre);
    SET v_id = LAST_INSERT_ID();
    INSERT INTO periodos (id_ciclo, numero, nombre) VALUES
        (v_id, 1, 'Parcial 1'), (v_id, 2, 'Parcial 2'), (v_id, 3, 'Parcial 3');
    COMMIT;

    SELECT v_id AS id_ciclo;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_cambiar_estado_periodo`;
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_estado_periodo`(IN p_id INT, IN p_abierto BOOLEAN)
BEGIN
    UPDATE periodos SET abierto = p_abierto WHERE id = p_id;
    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS ciclo
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_captura_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_captura_calificaciones`(IN p_grado VARCHAR(20), IN p_id_periodo INT)
BEGIN
    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS ciclo
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id_periodo;

    SELECT a.id, a.nombre
    FROM alumnos a
    WHERE a.activo = TRUE AND TRIM(a.grado) = p_grado
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    JOIN materia_grupos g ON g.id_materia = m.id AND g.grado = p_grado
    WHERE m.activo = TRUE
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, k.calificacion
    FROM calificaciones k
    JOIN alumnos a ON a.id = k.id_alumno AND a.activo = TRUE AND TRIM(a.grado) = p_grado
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
                                 WHERE g.id_materia = t.id_materia AND g.grado = TRIM(a.grado) AND m.activo = TRUE)) THEN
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
    DECLARE v_grado VARCHAR(20);
    SELECT TRIM(grado) INTO v_grado FROM alumnos WHERE id = p_id_alumno;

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
        OR MAX(m.activo) = TRUE AND EXISTS (SELECT 1 FROM materia_grupos g WHERE g.id_materia = m.id AND g.grado = v_grado)
    ORDER BY m.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_reporte_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_reporte_calificaciones`(IN p_grado VARCHAR(20), IN p_id_ciclo INT)
BEGIN
    SELECT id, nombre FROM ciclos WHERE id = p_id_ciclo;

    SELECT a.id, a.nombre, TRIM(a.grado) AS grado
    FROM alumnos a
    WHERE a.activo = TRUE AND TRIM(a.grado) = p_grado
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    WHERE (m.activo = TRUE AND EXISTS (SELECT 1 FROM materia_grupos g WHERE g.id_materia = m.id AND g.grado = p_grado))
       OR EXISTS (SELECT 1 FROM calificaciones k
                  JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                  JOIN alumnos a ON a.id = k.id_alumno AND a.activo = TRUE AND TRIM(a.grado) = p_grado
                  WHERE k.id_materia = m.id)
    ORDER BY m.nombre;

    SELECT k.id_alumno, k.id_materia, p.numero, k.calificacion
    FROM calificaciones k
    JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
    JOIN alumnos a ON a.id = k.id_alumno AND a.activo = TRUE AND TRIM(a.grado) = p_grado;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_historial_calificaciones`;
DELIMITER ;;
CREATE PROCEDURE `sp_historial_calificaciones`(IN p_id_alumno INT)
BEGIN
    SELECT id, nombre, grado FROM alumnos WHERE id = p_id_alumno;

    SELECT h.id, m.nombre AS materia, c.nombre AS ciclo, p.nombre AS periodo,
           h.valor_anterior, h.valor_nuevo, ad.nombre AS cambiado_por, h.cambiado_en
    FROM calificaciones_historial h
    JOIN materias m ON m.id = h.id_materia
    JOIN periodos p ON p.id = h.id_periodo
    JOIN ciclos c ON c.id = p.id_ciclo
    LEFT JOIN admins ad ON ad.id = h.cambiado_por
    WHERE h.id_alumno = p_id_alumno
    ORDER BY h.cambiado_en DESC, h.id DESC
    LIMIT 500;
END ;;
DELIMITER ;
