#!/usr/bin/env python3
"""
Progress Logger Utility
Utilidad para enviar mensajes de progreso desde scripts Python a executePython.ts
"""

import sys
import json
import os

class ProgressLogger:
    """
    Clase para enviar mensajes de progreso estructurados via stderr
    que serán capturados por executePython.ts
    """
    
    def log_info(self, message: str):
        """Envía un mensaje informativo"""
        info_data = {"info": message}
        print(json.dumps(info_data), file=sys.stderr, flush=True)
        
    def log_error(self, message: str):
        """Envía un mensaje de error"""
        error_data = {"error": message}
        print(json.dumps(error_data), file=sys.stderr, flush=True)
        
    def log_debug(self, message: str):
        """Envía un mensaje de debug"""
        debug_data = {"debug": message}
        print(json.dumps(debug_data), file=sys.stderr, flush=True)

# Instancia global para uso fácil
progress_logger = ProgressLogger()

def log_info(message: str):
    """Función de conveniencia para logging de info"""
    progress_logger.log_info(message)

def log_error(message: str):
    """Función de conveniencia para logging de error"""
    progress_logger.log_error(message)

def log_debug(message: str):
    """Función de conveniencia para logging de debug"""
    progress_logger.log_debug(message)


def emit_directory_progress(current: int, total: int, file_path: str) -> None:
    """One {"progress": ...} stderr line per analysed file (parsed by executePython.ts)."""
    percentage = int((current / total) * 100) if total > 0 else 0
    file_name = os.path.basename(file_path)
    print(json.dumps({'progress': {'current': current, 'total': total, 'percentage': percentage, 'fileName': file_name, 'message': f'Analyzing {file_name}... ({current}/{total})'}}), file=sys.stderr)


def emit_file_limit(kept: int, found: int) -> None:
    """The folder has more files than one analysis takes: the host tells the person (executePython.ts)."""
    print(json.dumps({'fileLimit': {'kept': kept, 'found': found}}), file=sys.stderr, flush=True)
