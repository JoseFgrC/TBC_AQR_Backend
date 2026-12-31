-- =====================================================================
--  2026-12-30 · Semestres y materias por semestre
--  - En la interfaz, la API y los PDF "Ciclo" pasa a llamarse "Semestre". La tabla sigue siendo
--    `ciclos` (renombrarla rompería llaves, historial, procedimientos y respaldos anteriores).
--  - ciclos: fecha_inicio, fecha_fin y estado (actual | proximo | terminado). Solo un semestre
--    actual: lo garantiza el índice único uq_ciclos_actual sobre la columna generada actual_unico
--    (1 si es el actual; NULL en los demás, y los NULL no chocan entre sí).
--  - Tabla ciclo_materias: qué materias se imparten a qué grupos EN CADA semestre. Reemplaza a
--    materia_grupos (asignación global), que se copia a cada semestre existente y se borra solo si la
--    copia está completa. Si había asignaciones y ningún ciclo, primero se crea un semestre actual.
--  - Datos de los ciclos existentes: fechas del semestre que contiene su fecha de creación (Ago–Ene o
--    Feb–Jul); el más reciente queda como actual y los demás como terminados. No se borra ni se cambia
--    ninguna calificación ni el historial.
--  - Procedimientos: semestres (sp_crear_semestre, sp_guardar_semestre, sp_semestres_alumno), materias
--    (sp_listar_materias, sp_guardar_materia, sp_crear_materias, sp_borrar_materia,
--    sp_guardar_asignaciones), captura, boleta, reporte, historial y grupos usan ciclo_materias.
--  Se puede correr más de una vez. Igual a lo que trae database/schema.sql. La aplica
--  deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-30_semestres.sql
--  Para volver atrás hacen falta el código anterior Y el respaldo previo (materia_grupos ya no existe).
-- =====================================================================

CREATE TABLE IF NOT EXISTS `ciclo_materias` (
  `id_ciclo` int NOT NULL,
  `id_materia` int NOT NULL,
  `id_grupo` int NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_ciclo`,`id_materia`,`id_grupo`),
  KEY `idx_ciclo_materias_materia` (`id_materia`),
  KEY `idx_ciclo_materias_grupo` (`id_grupo`),
  CONSTRAINT `fk_ciclo_materias_ciclo` FOREIGN KEY (`id_ciclo`) REFERENCES `ciclos` (`id`),
  CONSTRAINT `fk_ciclo_materias_materia` FOREIGN KEY (`id_materia`) REFERENCES `materias` (`id`),
  CONSTRAINT `fk_ciclo_materias_grupo` FOREIGN KEY (`id_grupo`) REFERENCES `grupos` (`id`)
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

DROP FUNCTION IF EXISTS `aqr_tmp_inicio_semestre`;
DELIMITER ;;
-- Primer día del semestre que contiene p_fecha: 1 de agosto (Ago–Ene) o 1 de febrero (Feb–Jul).
CREATE FUNCTION `aqr_tmp_inicio_semestre`(p_fecha DATE) RETURNS DATE DETERMINISTIC
BEGIN
    IF MONTH(p_fecha) >= 8 THEN RETURN MAKEDATE(YEAR(p_fecha), 1) + INTERVAL 7 MONTH; END IF;
    IF MONTH(p_fecha) = 1 THEN RETURN MAKEDATE(YEAR(p_fecha) - 1, 1) + INTERVAL 7 MONTH; END IF;
    RETURN MAKEDATE(YEAR(p_fecha), 1) + INTERVAL 1 MONTH;
END ;;
DELIMITER ;

-- ---------- Columnas de ciclos ----------
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND COLUMN_NAME = 'fecha_inicio'),
    'ALTER TABLE ciclos ADD COLUMN fecha_inicio date DEFAULT NULL AFTER nombre');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND COLUMN_NAME = 'fecha_fin'),
    'ALTER TABLE ciclos ADD COLUMN fecha_fin date DEFAULT NULL AFTER fecha_inicio');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND COLUMN_NAME = 'estado'),
    'ALTER TABLE ciclos ADD COLUMN estado enum(''actual'',''proximo'',''terminado'') DEFAULT NULL AFTER fecha_fin');

-- ---------- Sin ciclos pero con materias asignadas: un semestre actual para no perder la asignación ----------
DROP PROCEDURE IF EXISTS `aqr_tmp_semestre_inicial`;
DELIMITER ;;
CREATE PROCEDURE `aqr_tmp_semestre_inicial`()
BEGIN
    DECLARE v_inicio DATE DEFAULT aqr_tmp_inicio_semestre(CURDATE());
    DECLARE v_id INT;
    SET @aqr_asignaciones = 0;
    IF EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos') THEN
        PREPARE aqr_stmt FROM 'SELECT COUNT(*) INTO @aqr_asignaciones FROM materia_grupos WHERE id_grupo IS NOT NULL';
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
    END IF;
    IF @aqr_asignaciones > 0 AND NOT EXISTS (SELECT 1 FROM ciclos) THEN
        INSERT INTO ciclos (nombre, fecha_inicio, fecha_fin, estado)
        VALUES (CONCAT('Semestre ', DATE_FORMAT(v_inicio, '%Y-%m')), v_inicio, v_inicio + INTERVAL 6 MONTH - INTERVAL 1 DAY, 'actual');
        SET v_id = LAST_INSERT_ID();
        INSERT INTO periodos (id_ciclo, numero, nombre) VALUES (v_id, 1, 'Parcial 1'), (v_id, 2, 'Parcial 2'), (v_id, 3, 'Parcial 3');
    END IF;
END ;;
DELIMITER ;
CALL aqr_tmp_semestre_inicial();

-- ---------- Fechas y estado de los ciclos que aún no los tienen ----------
UPDATE ciclos
SET fecha_inicio = aqr_tmp_inicio_semestre(DATE(creado_en)),
    fecha_fin = aqr_tmp_inicio_semestre(DATE(creado_en)) + INTERVAL 6 MONTH - INTERVAL 1 DAY
WHERE fecha_inicio IS NULL OR fecha_fin IS NULL;

-- El más reciente sin estado queda como actual (solo si no hay ya uno); los demás sin estado, terminados.
SET @aqr_actual = IF(EXISTS (SELECT 1 FROM ciclos WHERE estado = 'actual'), NULL,
    (SELECT id FROM ciclos WHERE estado IS NULL ORDER BY creado_en DESC, id DESC LIMIT 1));
UPDATE ciclos SET estado = 'actual' WHERE id = @aqr_actual;
UPDATE ciclos SET estado = 'terminado' WHERE estado IS NULL;

CALL aqr_tmp_ddl((SELECT IS_NULLABLE = 'YES' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND COLUMN_NAME = 'estado'),
    'ALTER TABLE ciclos MODIFY fecha_inicio date NOT NULL, MODIFY fecha_fin date NOT NULL,
     MODIFY estado enum(''actual'',''proximo'',''terminado'') NOT NULL DEFAULT ''proximo''');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND COLUMN_NAME = 'actual_unico'),
    'ALTER TABLE ciclos ADD COLUMN actual_unico tinyint GENERATED ALWAYS AS (if((estado = _utf8mb4''actual''),1,NULL)) STORED AFTER estado');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND INDEX_NAME = 'uq_ciclos_actual'),
    'ALTER TABLE ciclos ADD UNIQUE KEY uq_ciclos_actual (actual_unico)');
CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ciclos' AND CONSTRAINT_NAME = 'chk_ciclos_fechas'),
    'ALTER TABLE ciclos ADD CONSTRAINT chk_ciclos_fechas CHECK ((fecha_fin > fecha_inicio))');

-- ---------- materia_grupos -> ciclo_materias (a cada semestre) y se borra si la copia está completa ----------
DROP PROCEDURE IF EXISTS `aqr_tmp_copiar_materias`;
DELIMITER ;;
CREATE PROCEDURE `aqr_tmp_copiar_materias`()
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'materia_grupos') THEN
        PREPARE aqr_stmt FROM 'INSERT IGNORE INTO ciclo_materias (id_ciclo, id_materia, id_grupo)
            SELECT c.id, mg.id_materia, mg.id_grupo FROM materia_grupos mg CROSS JOIN ciclos c WHERE mg.id_grupo IS NOT NULL';
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
        PREPARE aqr_stmt FROM 'SELECT COUNT(*) INTO @aqr_faltan FROM materia_grupos mg CROSS JOIN ciclos c
            LEFT JOIN ciclo_materias cm ON cm.id_ciclo = c.id AND cm.id_materia = mg.id_materia AND cm.id_grupo = mg.id_grupo
            WHERE mg.id_grupo IS NOT NULL AND cm.id_ciclo IS NULL';
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
        IF @aqr_faltan > 0 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La copia de materia_grupos a ciclo_materias quedó incompleta; no se borró materia_grupos';
        END IF;
        DROP TABLE materia_grupos;
    END IF;
END ;;
DELIMITER ;
CALL aqr_tmp_copiar_materias();

-- ---------- Procedimientos ----------
DROP PROCEDURE IF EXISTS `sp_crear_ciclo`;

DROP PROCEDURE IF EXISTS `sp_listar_ciclos`;
DELIMITER ;;
-- Semestres, del más reciente al más antiguo, y sus parciales.
CREATE PROCEDURE `sp_listar_ciclos`()
BEGIN
    SELECT id, nombre, DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio, DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin,
           estado, creado_en
    FROM ciclos ORDER BY fecha_inicio DESC, id DESC;
    SELECT id, id_ciclo, numero, nombre, abierto FROM periodos ORDER BY id_ciclo, numero;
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
    END IF;
    COMMIT;
    SELECT v_id AS id_ciclo;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_semestres_alumno`;
DELIMITER ;;
-- Semestres que ve un alumno en su portal: el actual y los terminados en los que tiene calificaciones
-- (nunca los próximos), del más reciente al más antiguo, y sus parciales.
CREATE PROCEDURE `sp_semestres_alumno`(IN p_id_alumno INT)
BEGIN
    SELECT c.id, c.nombre, c.estado
    FROM ciclos c
    WHERE c.estado = 'actual'
       OR (c.estado = 'terminado' AND EXISTS (SELECT 1 FROM calificaciones k JOIN periodos p ON p.id = k.id_periodo
                                              WHERE p.id_ciclo = c.id AND k.id_alumno = p_id_alumno))
    ORDER BY c.fecha_inicio DESC, c.id DESC;
    SELECT id, id_ciclo, numero, nombre, abierto FROM periodos ORDER BY id_ciclo, numero;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_cambiar_estado_periodo`;
DELIMITER ;;
-- Abre o cierra un parcial. Sin filas = el periodo no existe.
CREATE PROCEDURE `sp_cambiar_estado_periodo`(IN p_id INT, IN p_abierto BOOLEAN)
BEGIN
    UPDATE periodos SET abierto = p_abierto WHERE id = p_id;
    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS semestre
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_materias`;
DELIMITER ;;
-- Catálogo de materias; sus grupos en el semestre p_id_ciclo (NULL = ninguno) y en qué semestres y
-- grupos se ha usado cada una.
CREATE PROCEDURE `sp_listar_materias`(IN p_id_ciclo INT)
BEGIN
    SELECT m.id, m.nombre, m.activo,
           EXISTS (SELECT 1 FROM calificaciones k WHERE k.id_materia = m.id) AS con_calificaciones
    FROM materias m ORDER BY m.nombre;
    SELECT cm.id_materia, cm.id_grupo, g.nombre AS grado
    FROM ciclo_materias cm JOIN grupos g ON g.id = cm.id_grupo
    WHERE cm.id_ciclo = p_id_ciclo
    ORDER BY g.grado;
    SELECT cm.id_materia, c.id AS id_ciclo, c.nombre AS semestre, GROUP_CONCAT(g.nombre ORDER BY g.grado SEPARATOR ', ') AS grupos
    FROM ciclo_materias cm JOIN ciclos c ON c.id = cm.id_ciclo JOIN grupos g ON g.id = cm.id_grupo
    GROUP BY cm.id_materia, c.id, c.nombre, c.fecha_inicio
    ORDER BY c.fecha_inicio DESC, c.id DESC;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_guardar_materia`;
DELIMITER ;;
-- p_id NULL crea la materia; si no, la edita. NULL conserva el nombre o el estado. Devuelve id_materia
-- NULL si p_id no existe. Los grupos se asignan por semestre (sp_guardar_asignaciones).
CREATE PROCEDURE `sp_guardar_materia`(
    IN p_id INT,
    IN p_nombre VARCHAR(100),
    IN p_activo BOOLEAN
)
BEGIN
    DECLARE v_id INT DEFAULT p_id;
    IF v_id IS NULL THEN
        INSERT INTO materias (nombre) VALUES (p_nombre);
        SET v_id = LAST_INSERT_ID();
    ELSEIF NOT EXISTS (SELECT 1 FROM materias WHERE id = v_id) THEN
        SET v_id = NULL;
    ELSE
        UPDATE materias SET nombre = COALESCE(p_nombre, nombre), activo = COALESCE(p_activo, activo) WHERE id = v_id;
    END IF;
    SELECT v_id AS id_materia;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_crear_materias`;
DELIMITER ;;
-- Varias materias a la vez. p_nombres: ["Física", "Química"] (ya recortados y sin vacíos). Crea solo las
-- que no existen (la comparación no distingue mayúsculas ni acentos, igual que el índice único) y
-- devuelve cada nombre pedido con su id y si se creó ahora.
CREATE PROCEDURE `sp_crear_materias`(IN p_nombres JSON)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        DROP TEMPORARY TABLE IF EXISTS tmp_materias;
        RESIGNAL;
    END;

    DROP TEMPORARY TABLE IF EXISTS tmp_materias;
    CREATE TEMPORARY TABLE tmp_materias (
        nombre VARCHAR(100) NOT NULL,
        existia BOOLEAN NOT NULL DEFAULT FALSE,
        UNIQUE KEY (nombre)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

    START TRANSACTION;
    INSERT IGNORE INTO tmp_materias (nombre)
    SELECT j.nombre FROM JSON_TABLE(p_nombres, '$[*]' COLUMNS (nombre VARCHAR(100) PATH '$' ERROR ON ERROR)) AS j;
    UPDATE tmp_materias t JOIN materias m ON m.nombre = t.nombre SET t.existia = TRUE;
    INSERT INTO materias (nombre) SELECT nombre FROM tmp_materias WHERE existia = FALSE;
    COMMIT;

    SELECT m.id, m.nombre, NOT t.existia AS creada
    FROM tmp_materias t JOIN materias m ON m.nombre = t.nombre
    ORDER BY m.nombre;
    DROP TEMPORARY TABLE tmp_materias;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_borrar_materia`;
DELIMITER ;;
-- Borra una materia sin calificaciones (y sus asignaciones). resultado: borrada | con_calificaciones | no_existe.
CREATE PROCEDURE `sp_borrar_materia`(IN p_id INT)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;
    START TRANSACTION;
    IF NOT EXISTS (SELECT 1 FROM materias WHERE id = p_id FOR UPDATE) THEN
        COMMIT;
        SELECT 'no_existe' AS resultado;
    ELSEIF EXISTS (SELECT 1 FROM calificaciones WHERE id_materia = p_id)
        OR EXISTS (SELECT 1 FROM calificaciones_historial WHERE id_materia = p_id) THEN
        COMMIT;
        SELECT 'con_calificaciones' AS resultado;
    ELSE
        DELETE FROM ciclo_materias WHERE id_materia = p_id;
        DELETE FROM materias WHERE id = p_id;
        COMMIT;
        SELECT 'borrada' AS resultado;
    END IF;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_guardar_asignaciones`;
DELIMITER ;;
-- Reemplaza qué materias se imparten a qué grupos en un semestre. p_datos: [{"id_materia":1,"id_grupo":2}, ...].
-- Grupos: activos o que ya estaban asignados en ese semestre. Devuelve cuántas asignaciones quedaron
-- (o NULL si el semestre no existe).
CREATE PROCEDURE `sp_guardar_asignaciones`(IN p_id_ciclo INT, IN p_datos JSON)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        DROP TEMPORARY TABLE IF EXISTS tmp_asignaciones;
        RESIGNAL;
    END;

    IF NOT EXISTS (SELECT 1 FROM ciclos WHERE id = p_id_ciclo) THEN
        SELECT NULL AS asignaciones;
    ELSE
        DROP TEMPORARY TABLE IF EXISTS tmp_asignaciones;
        CREATE TEMPORARY TABLE tmp_asignaciones (id_materia INT NOT NULL, id_grupo INT NOT NULL, PRIMARY KEY (id_materia, id_grupo));
        INSERT IGNORE INTO tmp_asignaciones (id_materia, id_grupo)
        SELECT j.id_materia, j.id_grupo FROM JSON_TABLE(p_datos, '$[*]' COLUMNS (
            id_materia INT PATH '$.id_materia' ERROR ON EMPTY ERROR ON ERROR,
            id_grupo INT PATH '$.id_grupo' ERROR ON EMPTY ERROR ON ERROR
        )) AS j;
        IF EXISTS (SELECT 1 FROM tmp_asignaciones t LEFT JOIN materias m ON m.id = t.id_materia WHERE m.id IS NULL) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Una materia elegida no existe';
        END IF;
        IF EXISTS (SELECT 1 FROM tmp_asignaciones t LEFT JOIN grupos g ON g.id = t.id_grupo
                     AND (g.activo = TRUE OR EXISTS (SELECT 1 FROM ciclo_materias cm WHERE cm.id_ciclo = p_id_ciclo AND cm.id_grupo = g.id))
                   WHERE g.id IS NULL) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Un grupo elegido no existe o está desactivado';
        END IF;
        START TRANSACTION;
        DELETE FROM ciclo_materias WHERE id_ciclo = p_id_ciclo;
        INSERT INTO ciclo_materias (id_ciclo, id_materia, id_grupo) SELECT p_id_ciclo, id_materia, id_grupo FROM tmp_asignaciones;
        COMMIT;
        SELECT COUNT(*) AS asignaciones FROM tmp_asignaciones;
        DROP TEMPORARY TABLE tmp_asignaciones;
    END IF;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_captura_calificaciones`;
DELIMITER ;;
-- Tabla de captura de un grupo en un parcial: grupo, periodo, alumnos activos del grupo, materias activas
-- asignadas al grupo EN EL SEMESTRE del parcial y las calificaciones ya capturadas.
CREATE PROCEDURE `sp_captura_calificaciones`(IN p_id_grupo INT, IN p_id_periodo INT)
BEGIN
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS semestre
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id_periodo;

    SELECT a.id, a.nombre
    FROM alumnos a
    WHERE a.activo = TRUE AND a.id_grupo = p_id_grupo
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    JOIN ciclo_materias cm ON cm.id_materia = m.id AND cm.id_grupo = p_id_grupo
    JOIN periodos p ON p.id = p_id_periodo AND p.id_ciclo = cm.id_ciclo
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
               JOIN alumnos a ON a.id = t.id_alumno
               WHERE NOT EXISTS (SELECT 1 FROM ciclo_materias cm JOIN materias m ON m.id = cm.id_materia
                                 WHERE cm.id_ciclo = v_id_ciclo AND cm.id_materia = t.id_materia
                                   AND cm.id_grupo = a.id_grupo AND m.activo = TRUE)) THEN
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
    DECLARE v_id_grupo INT;
    SELECT id_grupo INTO v_id_grupo FROM alumnos WHERE id = p_id_alumno;

    SELECT id, nombre, grado, activo, foto_url FROM alumnos WHERE id = p_id_alumno;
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
-- Reporte de un grupo en un semestre: semestre, grupo, alumnos (activos del grupo y dados de baja con
-- calificaciones en el semestre), materias (activas asignadas al grupo en el semestre o con calificaciones
-- de esos alumnos) y cada calificación con su número de parcial.
CREATE PROCEDURE `sp_reporte_calificaciones`(IN p_id_grupo INT, IN p_id_ciclo INT)
BEGIN
    SELECT id, nombre, estado FROM ciclos WHERE id = p_id_ciclo;
    SELECT id, nombre, activo FROM grupos WHERE id = p_id_grupo;

    SELECT a.id, a.nombre, a.grado, a.activo, a.foto_url
    FROM alumnos a
    WHERE a.id_grupo = p_id_grupo
      AND (a.activo = TRUE OR EXISTS (SELECT 1 FROM calificaciones k
                                      JOIN periodos p ON p.id = k.id_periodo AND p.id_ciclo = p_id_ciclo
                                      WHERE k.id_alumno = a.id))
    ORDER BY a.nombre, a.id;

    SELECT m.id, m.nombre
    FROM materias m
    WHERE (m.activo = TRUE AND EXISTS (SELECT 1 FROM ciclo_materias cm
                                       WHERE cm.id_ciclo = p_id_ciclo AND cm.id_materia = m.id AND cm.id_grupo = p_id_grupo))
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

DROP PROCEDURE IF EXISTS `sp_historial_calificaciones`;
DELIMITER ;;
-- Cambios de las calificaciones de un alumno, del más reciente al más antiguo (máximo 500).
-- Sin filas en el primero = no existe el alumno.
CREATE PROCEDURE `sp_historial_calificaciones`(IN p_id_alumno INT)
BEGIN
    SELECT id, nombre, grado FROM alumnos WHERE id = p_id_alumno;

    SELECT h.id, m.nombre AS materia, c.nombre AS semestre, p.nombre AS periodo,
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

-- ---------- Grupos: sus materias son las del semestre actual ----------
DROP PROCEDURE IF EXISTS `sp_listar_grupos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_grupos`()
BEGIN
    SELECT g.id, g.grado, g.nombre, g.activo, g.creado_en,
           (SELECT COUNT(*) FROM alumnos a WHERE a.id_grupo = g.id AND a.activo = TRUE) AS total_alumnos,
           (SELECT GROUP_CONCAT(m.nombre ORDER BY m.nombre SEPARATOR ', ')
              FROM ciclo_materias cm
              JOIN ciclos c ON c.id = cm.id_ciclo AND c.estado = 'actual'
              JOIN materias m ON m.id = cm.id_materia
             WHERE cm.id_grupo = g.id AND m.activo = TRUE) AS materias
    FROM grupos g
    ORDER BY g.grado;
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
    -- Copia del nombre (compatibilidad): sigue al grupo.
    UPDATE alumnos a JOIN grupos g ON g.id = a.id_grupo SET a.grado = g.nombre WHERE g.id = p_id;
    COMMIT;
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
    FROM ciclo_materias cm
    JOIN ciclos c ON c.id = cm.id_ciclo AND c.estado = 'actual'
    JOIN materias m ON m.id = cm.id_materia
    WHERE cm.id_grupo = p_id
    ORDER BY m.nombre;
END ;;
DELIMITER ;

-- ---------- Limpieza ----------
DROP PROCEDURE IF EXISTS `aqr_tmp_ddl`;
DROP PROCEDURE IF EXISTS `aqr_tmp_semestre_inicial`;
DROP PROCEDURE IF EXISTS `aqr_tmp_copiar_materias`;
DROP FUNCTION IF EXISTS `aqr_tmp_inicio_semestre`;
