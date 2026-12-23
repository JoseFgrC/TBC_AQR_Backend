-- =====================================================================
--  TBC AQR - Esquema completo de la base de datos (tablas + funciones + procedimientos)
--  Volcado de la BD real (2026-10-09): es la única fuente del esquema.
--  Incluye database/migraciones/2026-10-26_recuperacion_telegram.sql.
--  Incluye database/migraciones/2026-12-20_calificaciones.sql.
--  Incluye database/migraciones/2026-12-21_sesiones_y_bajas.sql.
--  Incluye database/migraciones/2026-12-22_grupos.sql.
--  Incluye database/migraciones/2026-12-22_portal_alumno.sql.
--  Incluye database/migraciones/2026-12-23_escuela_y_cuentas.sql.
--  Crea la BD desde cero:  mysql -u root -p < database/schema.sql
--  Después crea la primera directora:  npm run crear-admin -- "Nombre" correo   (pide la contraseña)
--  Y ajusta el horario real con PUT /api/horarios/semana (viene lunes a viernes 13:00-18:00).
-- =====================================================================

CREATE DATABASE IF NOT EXISTS TBC_AQR CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE TBC_AQR;

SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE `admins` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(100) NOT NULL,
  `email` varchar(150) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `rol` enum('directora','escaner') NOT NULL DEFAULT 'escaner',
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `password_cambiado_en` datetime DEFAULT NULL,
  `token_version` int NOT NULL DEFAULT '0',
  `debe_cambiar_password` tinyint(1) NOT NULL DEFAULT '0',
  `ultimo_acceso` datetime DEFAULT NULL,
  `telegram_chat_id` varchar(50) DEFAULT NULL,
  `telegram_vinculado_en` datetime DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  UNIQUE KEY `uq_admins_telegram_chat_id` (`telegram_chat_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Códigos de un solo uso de las cuentas (solo el HMAC-SHA256; uno vigente por cuenta y tipo).
CREATE TABLE `admin_codigos` (
  `id_admin` int NOT NULL,
  `tipo` enum('vincular_telegram','recuperar_password') NOT NULL,
  `codigo_hash` char(64) NOT NULL,
  `intentos` tinyint NOT NULL DEFAULT '0',
  `expira_en` datetime NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_admin`,`tipo`),
  KEY `idx_admin_codigos_hash` (`codigo_hash`),
  CONSTRAINT `fk_admin_codigos_admin` FOREIGN KEY (`id_admin`) REFERENCES `admins` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `alumno_tutores` (
  `id_alumno` int NOT NULL,
  `id_padre` int NOT NULL,
  `parentesco` varchar(30) DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_alumno`,`id_padre`),
  KEY `idx_alumno_tutores_padre` (`id_padre`),
  CONSTRAINT `fk_alumno_tutores_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_alumno_tutores_padre` FOREIGN KEY (`id_padre`) REFERENCES `padres` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `grupos` (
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

CREATE TABLE `grupos_migracion_pendientes` (
  `origen` varchar(20) NOT NULL,
  `valor` varchar(20) NOT NULL,
  `registros` int NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`origen`,`valor`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `alumnos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(150) NOT NULL,
  `id_grupo` int DEFAULT NULL,
  `grado` varchar(20) DEFAULT NULL,
  `foto_url` varchar(500) DEFAULT NULL,
  `qr_token` varchar(100) NOT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `baja_en` datetime DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `qr_token` (`qr_token`),
  KEY `idx_qr_token` (`qr_token`),
  KEY `fk_alumnos_grupo` (`id_grupo`),
  CONSTRAINT `fk_alumnos_grupo` FOREIGN KEY (`id_grupo`) REFERENCES `grupos` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Cuenta del portal del alumno (separada de admins; ver database/migraciones/2026-12-22_portal_alumno.sql).
CREATE TABLE `alumno_cuentas` (
  `id_alumno` int NOT NULL,
  `numero` char(6) NOT NULL,
  `password_hash` varchar(255) DEFAULT NULL,
  `token_version` int NOT NULL DEFAULT '0',
  `codigo_hash` char(64) DEFAULT NULL,
  `codigo_vence` datetime DEFAULT NULL,
  `intentos` tinyint NOT NULL DEFAULT '0',
  `bloqueada_hasta` datetime DEFAULT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `ultimo_acceso` datetime DEFAULT NULL,
  `activada_en` datetime DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_alumno`),
  UNIQUE KEY `uq_alumno_cuentas_numero` (`numero`),
  CONSTRAINT `fk_alumno_cuentas_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`),
  CONSTRAINT `chk_alumno_cuentas_numero` CHECK (regexp_like(`numero`, _utf8mb4'^[1-9][0-9]{5}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `asistencias` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_alumno` int NOT NULL,
  `tipo` enum('entrada','salida') NOT NULL,
  `estado` enum('puntual','retardo','anticipada') DEFAULT NULL,
  `hora_programada` time DEFAULT NULL,
  `fecha_hora` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `registrado_por` int DEFAULT NULL,
  `notificacion_enviada` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `registrado_por` (`registrado_por`),
  KEY `idx_alumno_fecha` (`id_alumno`,`fecha_hora`),
  CONSTRAINT `asistencias_ibfk_1` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`),
  CONSTRAINT `asistencias_ibfk_2` FOREIGN KEY (`registrado_por`) REFERENCES `admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `avisos_falta` (
  `id_alumno` int NOT NULL,
  `fecha` date NOT NULL,
  `tutores_notificados` tinyint NOT NULL DEFAULT '0',
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_alumno`,`fecha`),
  CONSTRAINT `fk_avisos_falta_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
-- Datos de la escuela (una fila): ver database/migraciones/2026-12-23_escuela_y_cuentas.sql.
CREATE TABLE `escuela` (
  `id` tinyint NOT NULL DEFAULT '1',
  `nombre` varchar(150) NOT NULL,
  `nombre_corto` varchar(40) NOT NULL,
  `cct` varchar(10) DEFAULT NULL,
  `direccion` varchar(255) DEFAULT NULL,
  `turno` enum('matutino','vespertino','nocturno','mixto') DEFAULT NULL,
  `logo_url` varchar(500) DEFAULT NULL,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_escuela_unica` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `configuracion` (
  `id` tinyint NOT NULL DEFAULT '1',
  `tolerancia_minutos` smallint NOT NULL DEFAULT '15',
  `consejo_tecnico_ultimo_viernes` tinyint(1) NOT NULL DEFAULT '1',
  `aviso_no_llego` tinyint(1) NOT NULL DEFAULT '1',
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_configuracion_tolerancia` CHECK ((`tolerancia_minutos` between 0 and 240)),
  CONSTRAINT `chk_configuracion_unica` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `credenciales_historial` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_alumno` int NOT NULL,
  `qr_token_anterior` varchar(100) DEFAULT NULL,
  `motivo` varchar(255) DEFAULT NULL,
  `fecha` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `id_alumno` (`id_alumno`),
  CONSTRAINT `credenciales_historial_ibfk_1` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `dias_especiales` (
  `fecha` date NOT NULL,
  `tipo` enum('sin_clases','horario_especial') NOT NULL,
  `hora_entrada` time DEFAULT NULL,
  `hora_salida` time DEFAULT NULL,
  `descripcion` varchar(150) DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`fecha`),
  CONSTRAINT `chk_dias_especiales_horas` CHECK ((((`tipo` = _utf8mb4'sin_clases') and (`hora_entrada` is null) and (`hora_salida` is null)) or ((`tipo` = _utf8mb4'horario_especial') and (`hora_entrada` < `hora_salida`))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `horarios` (
  `dia_semana` tinyint NOT NULL,
  `hora_entrada` time NOT NULL,
  `hora_salida` time NOT NULL,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`dia_semana`),
  CONSTRAINT `chk_horarios_dia` CHECK ((`dia_semana` between 1 and 7)),
  CONSTRAINT `chk_horarios_horas` CHECK ((`hora_entrada` < `hora_salida`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `padres` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(150) NOT NULL,
  `telefono` varchar(20) DEFAULT NULL,
  `telegram_chat_id` varchar(50) DEFAULT NULL,
  `telegram_vinculado` tinyint(1) NOT NULL DEFAULT '0',
  `notificaciones_activas` tinyint(1) NOT NULL DEFAULT '1',
  `codigo_vinculacion` varchar(40) DEFAULT NULL,
  `codigo_expira` datetime DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `telegram_chat_id` (`telegram_chat_id`),
  UNIQUE KEY `uq_padres_codigo_vinculacion` (`codigo_vinculacion`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------- Calificaciones ----------
-- Un ciclo (p. ej. "Semestre 2026-B") tiene 3 parciales. Cada parcial vale de 0 a 10 con un decimal;
-- una materia se aprueba si la suma de sus 3 parciales es de 24 o más. Las materias se asignan a
-- grupos (el texto de alumnos.grado). Sin ON DELETE CASCADE: un alumno con calificaciones no se
-- borra (se desactiva con alumnos.activo).
CREATE TABLE `ciclos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(60) NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ciclos_nombre` (`nombre`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `periodos` (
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
CREATE TABLE `materias` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nombre` varchar(100) NOT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_materias_nombre` (`nombre`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `materia_grupos` (
  `id_materia` int NOT NULL,
  `id_grupo` int NOT NULL,
  `grado` varchar(20) NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_materia`,`grado`),
  UNIQUE KEY `uq_materia_grupos_grupo` (`id_materia`,`id_grupo`),
  KEY `idx_materia_grupos_grado` (`grado`),
  KEY `fk_materia_grupos_grupo` (`id_grupo`),
  CONSTRAINT `fk_materia_grupos_grupo` FOREIGN KEY (`id_grupo`) REFERENCES `grupos` (`id`),
  CONSTRAINT `fk_materia_grupos_materia` FOREIGN KEY (`id_materia`) REFERENCES `materias` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
CREATE TABLE `calificaciones` (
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
CREATE TABLE `calificaciones_historial` (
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

-- Datos iniciales (la directora los ajusta desde el panel)
INSERT INTO configuracion (id) VALUES (1);
INSERT INTO escuela (id, nombre, nombre_corto, turno)
VALUES (1, 'Telebachillerato Comunitario No. 1 Las Guásimas', 'TBC 1 Las Guásimas', 'vespertino');
INSERT INTO horarios (dia_semana, hora_entrada, hora_salida) VALUES
    (1, '13:00', '18:00'), (2, '13:00', '18:00'), (3, '13:00', '18:00'),
    (4, '13:00', '18:00'), (5, '13:00', '18:00');

DELIMITER ;;
CREATE FUNCTION `fn_hora_entrada`(p_fecha DATE) RETURNS time
    READS SQL DATA
BEGIN
    RETURN COALESCE(
        (SELECT hora_entrada FROM dias_especiales WHERE fecha = p_fecha AND tipo = 'horario_especial'),
        (SELECT hora_entrada FROM horarios WHERE dia_semana = WEEKDAY(p_fecha) + 1)
    );
END ;;
DELIMITER ;
DELIMITER ;;
CREATE FUNCTION `fn_hora_salida`(p_fecha DATE) RETURNS time
    READS SQL DATA
BEGIN
    RETURN COALESCE(
        (SELECT hora_salida FROM dias_especiales WHERE fecha = p_fecha AND tipo = 'horario_especial'),
        (SELECT hora_salida FROM horarios WHERE dia_semana = WEEKDAY(p_fecha) + 1)
    );
END ;;
DELIMITER ;
DELIMITER ;;
CREATE FUNCTION `fn_motivo_sin_clases`(p_fecha DATE) RETURNS varchar(150) CHARSET utf8mb4
    READS SQL DATA
BEGIN
    DECLARE v_tipo VARCHAR(20);
    DECLARE v_descripcion VARCHAR(150);
    DECLARE v_consejo BOOLEAN;

    SELECT tipo, descripcion INTO v_tipo, v_descripcion
    FROM dias_especiales WHERE fecha = p_fecha;

    IF v_tipo = 'sin_clases' THEN
        RETURN COALESCE(v_descripcion, 'Día sin clases');
    ELSEIF v_tipo = 'horario_especial' THEN
        RETURN NULL;
    END IF;

    SELECT consejo_tecnico_ultimo_viernes INTO v_consejo FROM configuracion WHERE id = 1;
    
    IF v_consejo AND WEEKDAY(p_fecha) = 4 AND MONTH(p_fecha + INTERVAL 7 DAY) <> MONTH(p_fecha) THEN
        RETURN 'Consejo Técnico Escolar';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM horarios WHERE dia_semana = WEEKDAY(p_fecha) + 1) THEN
        RETURN 'Sin clases este día';
    END IF;

    RETURN NULL;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_actualizar_configuracion`(
    IN p_tolerancia_minutos SMALLINT,
    IN p_consejo_tecnico BOOLEAN,
    IN p_aviso_no_llego BOOLEAN
)
BEGIN
    UPDATE configuracion
    SET tolerancia_minutos = COALESCE(p_tolerancia_minutos, tolerancia_minutos),
        consejo_tecnico_ultimo_viernes = COALESCE(p_consejo_tecnico, consejo_tecnico_ultimo_viernes),
        aviso_no_llego = COALESCE(p_aviso_no_llego, aviso_no_llego)
    WHERE id = 1;

    SELECT tolerancia_minutos, consejo_tecnico_ultimo_viernes, aviso_no_llego
    FROM configuracion WHERE id = 1;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_actualizar_notificaciones`(
    IN p_id_padre INT,
    IN p_activas BOOLEAN
)
BEGIN
    UPDATE padres
    SET notificaciones_activas = p_activas
    WHERE id = p_id_padre;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_alumnos_sin_entrada`()
BEGIN
    DECLARE v_hoy DATE DEFAULT CURDATE();
    DECLARE v_entrada DATETIME;
    DECLARE v_salida DATETIME;
    DECLARE v_aplica BOOLEAN DEFAULT FALSE;

    IF fn_motivo_sin_clases(v_hoy) IS NULL THEN
        SET v_entrada = TIMESTAMP(v_hoy, fn_hora_entrada(v_hoy));
        SET v_salida = TIMESTAMP(v_hoy, fn_hora_salida(v_hoy));
        SELECT aviso_no_llego AND NOW() >= v_entrada + INTERVAL tolerancia_minutos MINUTE AND NOW() < v_salida
        INTO v_aplica
        FROM configuracion WHERE id = 1;
    END IF;

    DROP TEMPORARY TABLE IF EXISTS tmp_sin_entrada;
    CREATE TEMPORARY TABLE tmp_sin_entrada (id INT PRIMARY KEY, nombre VARCHAR(150));

    IF v_aplica THEN
        INSERT INTO tmp_sin_entrada (id, nombre)
        SELECT a.id, a.nombre
        FROM alumnos a
        WHERE a.activo = TRUE
          AND a.creado_en < v_entrada
          AND NOT EXISTS (SELECT 1 FROM asistencias s
                          WHERE s.id_alumno = a.id AND s.tipo = 'entrada'
                            AND s.fecha_hora >= v_hoy AND s.fecha_hora < v_hoy + INTERVAL 1 DAY)
          AND NOT EXISTS (SELECT 1 FROM avisos_falta f WHERE f.id_alumno = a.id AND f.fecha = v_hoy);
    END IF;

    SELECT id, nombre, v_hoy AS fecha, TIME_FORMAT(v_entrada, '%H:%i') AS hora_entrada
    FROM tmp_sin_entrada ORDER BY nombre;

    SELECT t.id_alumno, p.telegram_chat_id
    FROM tmp_sin_entrada x
    JOIN alumno_tutores t ON t.id_alumno = x.id
    JOIN padres p ON p.id = t.id_padre
    WHERE p.telegram_vinculado = TRUE
      AND p.notificaciones_activas = TRUE
      AND p.telegram_chat_id IS NOT NULL;

    DROP TEMPORARY TABLE tmp_sin_entrada;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_asignar_tutor`(
    IN p_id_alumno INT,
    IN p_id_padre INT,
    IN p_parentesco VARCHAR(30)
)
BEGIN
    INSERT INTO alumno_tutores (id_alumno, id_padre, parentesco)
    VALUES (p_id_alumno, p_id_padre, p_parentesco)
    ON DUPLICATE KEY UPDATE parentesco = VALUES(parentesco);
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_password_admin`(
    IN p_id INT,
    IN p_password_hash VARCHAR(255)
)
BEGIN
    UPDATE admins
    SET password_hash = p_password_hash, password_cambiado_en = NOW(), token_version = token_version + 1,
        debe_cambiar_password = FALSE
    WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_crear_admin`(
    IN p_nombre VARCHAR(100),
    IN p_email VARCHAR(150),
    IN p_password_hash VARCHAR(255),
    IN p_rol VARCHAR(20)
)
BEGIN
    IF EXISTS (SELECT 1 FROM admins WHERE email = p_email) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El email ya está registrado';
    END IF;

    INSERT INTO admins (nombre, email, password_hash, rol, activo)
    VALUES (p_nombre, p_email, p_password_hash, p_rol, TRUE);

    SELECT LAST_INSERT_ID() AS id_admin;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_crear_padre`(
IN p_nombre VARCHAR(150),
    IN p_telefono VARCHAR(20)
)
BEGIN
    INSERT INTO padres (nombre, telefono)
    VALUES (p_nombre, p_telefono);

    SELECT LAST_INSERT_ID() AS id_padre;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_eliminar_dia_especial`(IN p_fecha DATE)
BEGIN
    DELETE FROM dias_especiales WHERE fecha = p_fecha;
    SELECT ROW_COUNT() AS eliminados;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_guardar_dia_especial`(
    IN p_fecha DATE,
    IN p_tipo VARCHAR(20),
    IN p_hora_entrada TIME,
    IN p_hora_salida TIME,
    IN p_descripcion VARCHAR(150)
)
BEGIN
    IF p_tipo = 'horario_especial' AND (p_hora_entrada IS NULL OR p_hora_salida IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El horario especial necesita hora de entrada y de salida';
    END IF;
    IF p_tipo = 'horario_especial' AND p_hora_entrada >= p_hora_salida THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La hora de entrada debe ser anterior a la de salida';
    END IF;

    INSERT INTO dias_especiales (fecha, tipo, hora_entrada, hora_salida, descripcion)
    VALUES (p_fecha, p_tipo,
            IF(p_tipo = 'horario_especial', p_hora_entrada, NULL),
            IF(p_tipo = 'horario_especial', p_hora_salida, NULL),
            p_descripcion)
    ON DUPLICATE KEY UPDATE tipo = VALUES(tipo), hora_entrada = VALUES(hora_entrada),
                            hora_salida = VALUES(hora_salida), descripcion = VALUES(descripcion);
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_guardar_horario_dia`(
    IN p_dia_semana TINYINT,
    IN p_hora_entrada TIME,
    IN p_hora_salida TIME
)
BEGIN
    IF p_hora_entrada IS NULL THEN
        DELETE FROM horarios WHERE dia_semana = p_dia_semana;
    ELSEIF p_hora_entrada >= p_hora_salida THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La hora de entrada debe ser anterior a la de salida';
    ELSE
        INSERT INTO horarios (dia_semana, hora_entrada, hora_salida)
        VALUES (p_dia_semana, p_hora_entrada, p_hora_salida)
        ON DUPLICATE KEY UPDATE hora_entrada = VALUES(hora_entrada), hora_salida = VALUES(hora_salida);
    END IF;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_horario_de_fecha`(IN p_fecha DATE)
BEGIN
    DECLARE v_motivo VARCHAR(150) DEFAULT fn_motivo_sin_clases(p_fecha);

    SELECT p_fecha AS fecha,
           v_motivo IS NULL AS hay_clases,
           v_motivo AS motivo,
           IF(v_motivo IS NULL, TIME_FORMAT(fn_hora_entrada(p_fecha), '%H:%i'), NULL) AS hora_entrada,
           IF(v_motivo IS NULL, TIME_FORMAT(fn_hora_salida(p_fecha), '%H:%i'), NULL) AS hora_salida,
           IF(v_motivo IS NULL, TIME_FORMAT(fn_hora_entrada(p_fecha) + INTERVAL c.tolerancia_minutos MINUTE, '%H:%i'), NULL) AS limite_puntual,
           (SELECT tipo FROM dias_especiales WHERE fecha = p_fecha) AS dia_especial
    FROM configuracion c WHERE c.id = 1;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_admins`()
BEGIN
    SELECT id, nombre, email, rol, activo, creado_en, password_cambiado_en, ultimo_acceso, debe_cambiar_password
    FROM admins
    ORDER BY rol, nombre;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_estado_grupo`(IN p_id INT, IN p_activo BOOLEAN)
BEGIN
    UPDATE grupos SET activo = p_activo WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_revocar_sesiones_admin`(
    IN p_id INT
)
BEGIN
    UPDATE admins SET token_version = token_version + 1 WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_registrar_acceso_admin`(
    IN p_id INT
)
BEGIN
    UPDATE admins SET ultimo_acceso = NOW() WHERE id = p_id;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_listar_dias_especiales`(IN p_desde DATE, IN p_hasta DATE)
BEGIN
    SELECT fecha, tipo, TIME_FORMAT(hora_entrada, '%H:%i') AS hora_entrada,
           TIME_FORMAT(hora_salida, '%H:%i') AS hora_salida, descripcion
    FROM dias_especiales
    WHERE fecha BETWEEN p_desde AND p_hasta
    ORDER BY fecha;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_marcar_aviso_falta`(IN p_id_alumno INT, IN p_fecha DATE, IN p_tutores TINYINT)
BEGIN
    UPDATE avisos_falta SET tutores_notificados = p_tutores
    WHERE id_alumno = p_id_alumno AND fecha = p_fecha;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_marcar_notificacion_enviada`(
IN p_id_asistencia INT
)
BEGIN
    UPDATE asistencias
    SET notificacion_enviada = TRUE
    WHERE id = p_id_asistencia;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_email`(
    IN p_email VARCHAR(150)
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version, debe_cambiar_password
    FROM admins
    WHERE email = p_email
    LIMIT 1;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_id`(
    IN p_id INT
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version, debe_cambiar_password,
           UNIX_TIMESTAMP(password_cambiado_en) AS password_cambiado_ts
    FROM admins
    WHERE id = p_id;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_horarios`()
BEGIN
    SELECT dia_semana, TIME_FORMAT(hora_entrada, '%H:%i') AS hora_entrada, TIME_FORMAT(hora_salida, '%H:%i') AS hora_salida
    FROM horarios ORDER BY dia_semana;

    SELECT tolerancia_minutos, consejo_tecnico_ultimo_viernes, aviso_no_llego
    FROM configuracion WHERE id = 1;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_quitar_tutor`(
    IN p_id_alumno INT,
    IN p_id_padre INT
)
BEGIN
    DELETE FROM alumno_tutores WHERE id_alumno = p_id_alumno AND id_padre = p_id_padre;
    SELECT ROW_COUNT() AS eliminados;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_regenerar_qr`(
IN p_id_alumno INT,
    IN p_nuevo_token VARCHAR(100),
    IN p_motivo VARCHAR(255)
)
BEGIN
    DECLARE v_token_anterior VARCHAR(100);

    SELECT qr_token INTO v_token_anterior FROM alumnos WHERE id = p_id_alumno;

    INSERT INTO credenciales_historial (id_alumno, qr_token_anterior, motivo)
    VALUES (p_id_alumno, v_token_anterior, p_motivo);

    UPDATE alumnos SET qr_token = p_nuevo_token WHERE id = p_id_alumno;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_registrar_asistencia`(
    IN p_qr_token VARCHAR(100),
    IN p_registrado_por INT,
    IN p_confirmar_salida BOOLEAN
)
BEGIN
    DECLARE v_minutos_minimos INT DEFAULT 10;
    DECLARE v_id_alumno INT;
    DECLARE v_activo BOOLEAN;
    DECLARE v_entrada DATETIME;
    DECLARE v_salida DATETIME;
    DECLARE v_nuevo_tipo ENUM('entrada','salida');
    DECLARE v_estado ENUM('puntual','retardo','anticipada');
    DECLARE v_ahora DATETIME DEFAULT NOW();
    DECLARE v_motivo VARCHAR(150);
    DECLARE v_hora_entrada TIME;
    DECLARE v_hora_salida TIME;
    DECLARE v_hora_programada TIME;
    DECLARE v_tolerancia INT;
    DECLARE v_id_asistencia INT;
    DECLARE v_mensaje VARCHAR(200);

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    SELECT id, activo INTO v_id_alumno, v_activo
    FROM alumnos
    WHERE qr_token = p_qr_token
    LIMIT 1
    FOR UPDATE;

    IF v_id_alumno IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QR no reconocido';
    END IF;

    IF v_activo = FALSE THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Alumno inactivo';
    END IF;

    SET v_motivo = fn_motivo_sin_clases(DATE(v_ahora));
    IF v_motivo IS NOT NULL THEN
        SET v_mensaje = CONCAT('Hoy no hay clases (', v_motivo, ')');
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_mensaje;
    END IF;

    SET v_hora_entrada = fn_hora_entrada(DATE(v_ahora));
    SET v_hora_salida = fn_hora_salida(DATE(v_ahora));
    SELECT tolerancia_minutos INTO v_tolerancia FROM configuracion WHERE id = 1;

    SELECT MAX(IF(tipo = 'entrada', fecha_hora, NULL)), MAX(IF(tipo = 'salida', fecha_hora, NULL))
    INTO v_entrada, v_salida
    FROM asistencias
    WHERE id_alumno = v_id_alumno
      AND fecha_hora >= CURDATE() AND fecha_hora < CURDATE() + INTERVAL 1 DAY;

    IF v_entrada IS NULL THEN
        SET v_nuevo_tipo = 'entrada';
        SET v_hora_programada = v_hora_entrada;
        SET v_estado = IF(v_ahora > TIMESTAMP(DATE(v_ahora), v_hora_entrada) + INTERVAL v_tolerancia MINUTE, 'retardo', 'puntual');
    ELSEIF v_salida IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El alumno ya registró su entrada y su salida hoy';
    ELSEIF TIMESTAMPDIFF(MINUTE, v_entrada, v_ahora) < v_minutos_minimos THEN
        SET v_mensaje = CONCAT('Entrada ya registrada a las ', DATE_FORMAT(v_entrada, '%H:%i'),
                               '. La salida se permite después de ', v_minutos_minimos, ' minutos');
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_mensaje;
    ELSE
        SET v_nuevo_tipo = 'salida';
        SET v_hora_programada = v_hora_salida;
        SET v_estado = IF(v_ahora < TIMESTAMP(DATE(v_ahora), v_hora_salida), 'anticipada', 'puntual');
        -- Salida antes de la hora: solo si el escáner la confirmó (nunca una salida sin querer).
        IF v_estado = 'anticipada' AND NOT COALESCE(p_confirmar_salida, FALSE) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SALIDA_ANTICIPADA_SIN_CONFIRMAR';
        END IF;
    END IF;

    INSERT INTO asistencias (id_alumno, tipo, estado, hora_programada, fecha_hora, registrado_por)
    VALUES (v_id_alumno, v_nuevo_tipo, v_estado, v_hora_programada, v_ahora, p_registrado_por);
    SET v_id_asistencia = LAST_INSERT_ID();

    COMMIT;

    SELECT v_id_asistencia AS id_asistencia,
           a.id, a.nombre, a.grado, a.foto_url,
           v_nuevo_tipo AS tipo_registrado, v_estado AS estado,
           TIME_FORMAT(v_hora_programada, '%H:%i') AS hora_programada,
           v_ahora AS fecha_hora
    FROM alumnos a
    WHERE a.id = v_id_alumno;

    SELECT p.id, p.nombre, p.telegram_chat_id
    FROM alumno_tutores t
    JOIN padres p ON p.id = t.id_padre
    WHERE t.id_alumno = v_id_alumno
      AND p.telegram_vinculado = TRUE
      AND p.notificaciones_activas = TRUE
      AND p.telegram_chat_id IS NOT NULL;
END ;;
DELIMITER ;
DELIMITER ;;
CREATE PROCEDURE `sp_registrar_aviso_falta`(IN p_id_alumno INT, IN p_fecha DATE)
BEGIN
    INSERT IGNORE INTO avisos_falta (id_alumno, fecha) VALUES (p_id_alumno, p_fecha);
    SELECT ROW_COUNT() AS registrado;
END ;;
DELIMITER ;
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
DELIMITER ;;
CREATE PROCEDURE `sp_vincular_telegram`(
IN p_id_padre INT,
    IN p_chat_id VARCHAR(50)
)
BEGIN
    UPDATE padres
    SET telegram_chat_id = p_chat_id,
        telegram_vinculado = TRUE
    WHERE id = p_id_padre;
END ;;
DELIMITER ;

-- ---------- Calificaciones ----------
DELIMITER ;;
CREATE PROCEDURE `sp_listar_materias`()
BEGIN
    SELECT id, nombre, activo FROM materias ORDER BY nombre;
    SELECT mg.id_materia, mg.id_grupo, g.nombre AS grado
    FROM materia_grupos mg JOIN grupos g ON g.id = mg.id_grupo
    ORDER BY g.grado;
END ;;
DELIMITER ;
DELIMITER ;;
-- p_id NULL crea la materia; si no, la edita. p_activo NULL conserva el valor actual.
-- p_grupos: arreglo JSON de textos (["1°A","1°B"]) que reemplaza los grupos; NULL los conserva.
-- Devuelve id_materia NULL si p_id no existe.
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
DELIMITER ;;
CREATE PROCEDURE `sp_listar_ciclos`()
BEGIN
    SELECT id, nombre, creado_en FROM ciclos ORDER BY creado_en DESC, id DESC;
    SELECT id, id_ciclo, numero, nombre, abierto FROM periodos ORDER BY id_ciclo, numero;
END ;;
DELIMITER ;
DELIMITER ;;
-- Crea el ciclo con sus 3 parciales, abiertos.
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
DELIMITER ;;
-- Abre o cierra un parcial. Sin filas = el periodo no existe.
CREATE PROCEDURE `sp_cambiar_estado_periodo`(IN p_id INT, IN p_abierto BOOLEAN)
BEGIN
    UPDATE periodos SET abierto = p_abierto WHERE id = p_id;
    SELECT p.id, p.id_ciclo, p.numero, p.nombre, p.abierto, c.nombre AS ciclo
    FROM periodos p JOIN ciclos c ON c.id = p.id_ciclo
    WHERE p.id = p_id;
END ;;
DELIMITER ;
DELIMITER ;;
-- Tabla de captura de un grupo en un parcial: periodo, alumnos activos del grupo, materias activas
-- asignadas al grupo y las calificaciones ya capturadas. Sin filas en el primero = no existe el periodo.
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
DELIMITER ;;
-- Boleta de un alumno en un ciclo: alumno, ciclo y por materia P1, P2 y P3 (la suma y el estado los
-- calcula el backend). Materias: las activas de su grupo y cualquiera en la que ya tenga calificaciones.
-- Sin filas en el primero = no existe el alumno; en el segundo = no existe el ciclo.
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
DELIMITER ;;
-- Reporte de un grupo en un ciclo: ciclo, alumnos activos del grupo, materias (activas del grupo o
-- con calificaciones de esos alumnos en el ciclo) y cada calificación con su número de parcial.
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
DELIMITER ;;
-- Cambios de las calificaciones de un alumno, del más reciente al más antiguo (máximo 500).
-- Sin filas en el primero = no existe el alumno.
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


SET FOREIGN_KEY_CHECKS = 1;
